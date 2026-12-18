import * as z from 'zod';
import { HistoryItemSchema, SessionSummarySchema } from './session';

/** Sent first on every connection, so the extension can catch up on whatever it missed. */
export const HelloEventSchema = z.object({
  type: z.literal('hello'),
  sessions: z.array(SessionSummarySchema),
  unansweredCallIds: z.array(z.uuid()),
});

/**
 * In every event about a conversation. "rev" goes up by exactly one with each of them and never goes back, so a jump means
 * that something was missed. Only a server that didn't stop properly skips numbers, and then every connection was lost too.
 */
const aboutSession = { sessionId: z.uuid(), rev: z.int() };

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
  index: z.int(),
  item: HistoryItemSchema,
});

/** Everything the server can send on the event stream. */
export const ServerEventSchema = z.discriminatedUnion('type', [
  HelloEventSchema,
  SessionEventSchema,
  SessionDeletedEventSchema,
  DeltaEventSchema,
  ItemEventSchema,
]);

export type ServerEvent = z.infer<typeof ServerEventSchema>;
