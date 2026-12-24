import * as z from 'zod';
import { parseJson } from '../parseJson';

/** What SidePiper needs to know from a line that Claude printed. */
export type ClaudeOutput =
  /** Comes after every message, before that message goes to Anthropic. Says whether Claude uses an API key, not a sign-in. */
  | { readonly type: 'ready'; readonly tools: readonly string[]; readonly usesKey: boolean; readonly isAutoMode: boolean }
  /** Claude starts to write. A text that is still open was lost with a connection, and will come again. */
  | { readonly type: 'begin' }
  /** The next piece of a text. */
  | { readonly type: 'piece'; readonly text: string }
  /** A whole text, after all of its pieces. Only Claude's own, not what a helper that does a skill writes meanwhile. */
  | { readonly type: 'text'; readonly text: string }
  /** Claude wants to use these tools. Those of a tool server also arrive there, unless they are stopped before. */
  | { readonly type: 'uses'; readonly uses: readonly ToolUse[] }
  /** Claude Code didn't let Claude use a tool. In Auto mode its check decides that, unless it has no such mode after all. */
  | { readonly type: 'blocked'; readonly useId: string; readonly tool: string; readonly isByCheck: boolean }
  /**
   * Claude is done with the request. Stopping it counts as an error too. What Claude says about it can be missing, and so
   * can Claude Code's name for why it ended, such as "prompt_too_long". It lists every use of a tool that wasn't let
   * through, because it doesn't mention those of a skill that worked by itself before.
   */
  | { readonly type: 'end'; readonly isError: boolean; readonly text: string; readonly reason?: string; readonly blocked: readonly ToolUse[] }
  /** Claude Code's mark for why Anthropic's answer was a failure, such as "rate_limit". The end follows. */
  | { readonly type: 'failure'; readonly mark: string }
  /** A plan's usage limit has been reached. When it resets, in milliseconds since 1970, if Claude Code says. */
  | { readonly type: 'limit'; readonly resetsAt?: number }
  /** Anthropic didn't answer as it should, so Claude Code waits a little, then tries again, for at most "of" times. */
  | { readonly type: 'retry'; readonly attempt: number; readonly of: number }
  /** Not JSON, or something SidePiper depends on in a shape that it doesn't know. */
  | { readonly type: 'unreadable' };

export interface ToolUse {
  readonly id: string;
  /** As Claude Code calls it, such as "mcp__sidepiper__read_file". */
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

const ReadySchema = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  tools: z.array(z.string()),
  /** Where Claude Code got its API key. Missing in older versions. A value of another kind is as good as none. */
  apiKeySource: z.string().optional().catch(undefined),
  permissionMode: z.string().optional().catch(undefined),
});

const RetrySchema = z.object({ type: z.literal('system'), subtype: z.literal('api_retry'), attempt: z.int().min(1), max_retries: z.int().min(1) });

const BlockedSchema = z.object({ type: z.literal('system'), subtype: z.literal('permission_denied'), tool_use_id: z.string(), tool_name: z.string(), decision_reason_type: z.unknown().optional() });

/** Set for a helper that does a skill (D-128). Of those lines only the uses of tools count. */
const ParentSchema = z.string().nullish().catch(undefined);

const StreamSchema = z.object({
  type: z.literal('stream_event'),
  event: z.discriminatedUnion('type', [
    z.object({ type: z.literal('message_start') }),
    z.object({ type: z.literal('content_block_delta'), delta: z.object({ type: z.literal('text_delta'), text: z.string() }) }),
  ]),
  parent_tool_use_id: ParentSchema,
});

const AssistantSchema = z.object({
  type: z.literal('assistant'),
  message: z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() }).loose()) }),
  is_api_error_message: z.boolean().optional(),
  /** Claude Code's mark, with an error message. One of another kind still leaves the reply, with the general message. */
  error: z.string().optional().catch(undefined),
  parent_tool_use_id: ParentSchema,
});

const ToolUseSchema = z.object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: z.record(z.string(), z.unknown()) });

const ResultSchema = z.object({
  type: z.literal('result'),
  is_error: z.boolean(),
  result: z.string().optional(),
  terminal_reason: z.string().optional().catch(undefined),
  permission_denials: z.array(z.object({ tool_use_id: z.string(), tool_name: z.string(), tool_input: z.record(z.string(), z.unknown()) })).catch([]),
});

/** Only with a plan, never with an API key. */
const LimitSchema = z.object({
  type: z.literal('rate_limit_event'),
  rate_limit_info: z.object({
    status: z.string(),
    /** In seconds since 1970. One that can't be used is left out, because the limit was reached all the same. */
    resetsAt: z.int().positive().optional().catch(undefined),
  }),
});

const LineSchema = z.union([ReadySchema, RetrySchema, BlockedSchema, StreamSchema, AssistantSchema, ResultSchema, LimitSchema]);

const AnyLineSchema = z.object({ type: z.string(), subtype: z.unknown().optional() });

/** What the ready line names when Claude uses no API key of the owner's: none at all, or one that a sign-in made. */
const SIGN_IN_SOURCES = new Set(['none', '/login managed key']);

/** A request can't go on without these. Pieces of text aren't among them, because the whole text follows. */
function isNeeded({ type, subtype }: z.infer<typeof AnyLineSchema>): boolean {
  return type === 'assistant' || type === 'result' || (type === 'system' && subtype === 'init');
}

/** Returns null for everything SidePiper has no use for. Claude Code prints a lot more, and adds to it with every version. */
export function readClaudeOutput(line: string): ClaudeOutput | null {
  if (line.trim() === '') return null;
  const json = parseJson(line);
  const parsed = LineSchema.safeParse(json).data;
  switch (parsed?.type) {
    case 'system': {
      if (parsed.subtype === 'api_retry') return { type: 'retry', attempt: parsed.attempt, of: parsed.max_retries };
      if (parsed.subtype === 'permission_denied') return { type: 'blocked', useId: parsed.tool_use_id, tool: parsed.tool_name, isByCheck: parsed.decision_reason_type === 'classifier' };
      const { apiKeySource: source, tools, permissionMode } = parsed;
      return { type: 'ready', tools, usesKey: source !== undefined && !SIGN_IN_SOURCES.has(source), isAutoMode: permissionMode === 'auto' };
    }
    case 'stream_event':
      if (parsed.parent_tool_use_id) return null;
      return parsed.event.type === 'message_start' ? { type: 'begin' } : { type: 'piece', text: parsed.event.delta.text };
    case 'assistant': {
      // Not a reply. The end of the request says the same, in words.
      if (parsed.is_api_error_message) return parsed.error === undefined ? null : { type: 'failure', mark: parsed.error };
      const text = parsed.message.content.map((block) => (block.type === 'text' ? (block.text ?? '') : '')).join('');
      if (text.trim() !== '') return parsed.parent_tool_use_id ? null : { type: 'text', text };
      // Claude Code prints each part of an answer on a line of its own, so none of these comes with a text.
      const uses = parsed.message.content.flatMap((block) => {
        const use = ToolUseSchema.safeParse(block).data;
        return use ? [{ id: use.id, name: use.name, args: use.input }] : [];
      });
      return uses.length === 0 ? null : { type: 'uses', uses };
    }
    case 'result': {
      const reason = parsed.terminal_reason;
      const blocked = parsed.permission_denials.map((denial) => ({ id: denial.tool_use_id, name: denial.tool_name, args: denial.tool_input }));
      return { type: 'end', isError: parsed.is_error, text: parsed.result ?? '', ...(reason !== undefined && { reason }), blocked };
    }
    case 'rate_limit_event': {
      const { status, resetsAt } = parsed.rate_limit_info;
      if (status !== 'rejected') return null;
      return { type: 'limit', ...(resetsAt !== undefined && { resetsAt: resetsAt * 1000 }) };
    }
    case undefined: {
      const unknown = AnyLineSchema.safeParse(json).data;
      return !unknown || isNeeded(unknown) ? { type: 'unreadable' } : null;
    }
  }
}
