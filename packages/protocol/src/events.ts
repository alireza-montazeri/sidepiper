import * as z from 'zod';
import { MAX_SESSIONS, MAX_WAITING_CALLS } from './limits';
import { HistoryItemSchema, SessionSummarySchema } from './session';
import { MAX_CLAUDE_MESSAGE_BYTES } from './tools';

/**
 * One event on the stream, in characters. The largest an honest server sends is a call to write a file, whose arguments
 * came in one message from Claude: JSON written again is never longer than it came, and a character takes at least a
 * byte. The rest is room for what the event adds. Everything else is far smaller: a hello that lists every conversation
 * the server keeps is under 1 MB.
 */
export const MAX_EVENT_LENGTH = MAX_CLAUDE_MESSAGE_BYTES + 1024 * 1024;

/** Sent first on every connection, so the extension can catch up on whatever it missed. */
export const HelloEventSchema = z.object({
  type: z.literal('hello'),
  /**
   * No server keeps more than this in all, so a longer list is refused rather than drawn. A conversation that breaks a
   * rule is left out alone, so that the others still show, as an event that breaks one is.
   */
  sessions: z
    .array(z.unknown())
    .max(MAX_SESSIONS)
    .transform((listed) => listed.flatMap((session) => SessionSummarySchema.safeParse(session).data ?? [])),
  /** The calls the server still waits for in this project. Each follows as a "tool_call" event of its own. */
  unansweredCallIds: z.array(z.uuid()).max(MAX_WAITING_CALLS),
});

/**
 * In every event about a conversation. "rev" goes up by exactly one with each of them and never goes back, so a jump means
 * that something was missed. Only a server that didn't stop properly skips numbers, and then every connection was lost too.
 */
const aboutSession = { sessionId: z.uuid(), rev: z.int().min(0) };

/** A conversation is new, or its title, status or model changed. */
export const SessionEventSchema = z.object({ type: z.literal('session'), ...aboutSession, session: SessionSummarySchema });

export const SessionDeletedEventSchema = z.object({ type: z.literal('session_deleted'), ...aboutSession });

/** The next piece of the entry that Claude is writing. */
export const DeltaEventSchema = z.object({
  type: z.literal('delta'),
  ...aboutSession,
  text: z.string(),
  /** True if Claude lost its connection and writes this entry again from the start. Forget the earlier pieces then. */
  startsOver: z.boolean(),
});

/** A history entry at this position is finished, or has changed. A finished reply takes the place of its pieces. */
export const ItemEventSchema = z.object({
  type: z.literal('item'),
  ...aboutSession,
  index: z.int().min(0),
  item: HistoryItemSchema,
});

/**
 * Carry out this tool on the project. Sent again after every "hello" for as long as Claude waits for it, so the extension
 * must carry out each call only once. The tool can be one this extension doesn't know, and the arguments are Claude's, so
 * both are checked before anything is done.
 */
export const ToolCallEventSchema = z.object({
  type: z.literal('tool_call'),
  sessionId: z.uuid(),
  callId: z.uuid(),
  tool: z.string(),
  args: z.unknown(),
  /**
   * Claude Code's own check looked at this call and let it pass, because the message turned on Auto mode (D-127). Never
   * on a call that only reads, which isn't checked. The extension asks the user anyway unless they turned it on there too.
   */
  checked: z.literal(true).optional().catch(undefined),
});

/** Claude no longer waits for this call: stop it, and send no result. */
export const ToolCancelEventSchema = z.object({ type: z.literal('tool_cancel'), sessionId: z.uuid(), callId: z.uuid() });

/** Everything the server can send on the event stream. */
export const ServerEventSchema = z.discriminatedUnion('type', [
  HelloEventSchema,
  SessionEventSchema,
  SessionDeletedEventSchema,
  DeltaEventSchema,
  ItemEventSchema,
  ToolCallEventSchema,
  ToolCancelEventSchema,
]);

export type ServerEvent = z.infer<typeof ServerEventSchema>;
export type ToolCallEvent = z.infer<typeof ToolCallEventSchema>;
export type ToolCancelEvent = z.infer<typeof ToolCancelEventSchema>;
