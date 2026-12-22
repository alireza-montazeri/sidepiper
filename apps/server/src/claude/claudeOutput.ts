import * as z from 'zod';
import { parseJson } from '../parseJson';

/** What SidePiper needs to know from a line that Claude printed. */
export type ClaudeOutput =
  /** Comes after every message, before that message goes to Anthropic. Says whether Claude uses an API key, not a sign-in. */
  | { readonly type: 'ready'; readonly tools: readonly string[]; readonly usesKey: boolean }
  /** Claude starts to write. A text that is still open was lost with a connection, and will come again. */
  | { readonly type: 'begin' }
  /** The next piece of a text. */
  | { readonly type: 'piece'; readonly text: string }
  /** A whole text, after all of its pieces. */
  | { readonly type: 'text'; readonly text: string }
  /**
   * Claude is done with the request. Stopping it counts as an error too. What Claude says about it can be missing, and so
   * can Claude Code's name for why it ended, such as "prompt_too_long".
   */
  | { readonly type: 'end'; readonly isError: boolean; readonly text: string; readonly reason?: string }
  /** Claude Code's mark for why Anthropic's answer was a failure, such as "rate_limit". The end follows. */
  | { readonly type: 'failure'; readonly mark: string }
  /** A plan's usage limit has been reached. When it resets, in milliseconds since 1970, if Claude Code says. */
  | { readonly type: 'limit'; readonly resetsAt?: number }
  /** Anthropic didn't answer as it should, so Claude Code waits a little, then tries again, for at most "of" times. */
  | { readonly type: 'retry'; readonly attempt: number; readonly of: number }
  /** Not JSON, or something SidePiper depends on in a shape that it doesn't know. */
  | { readonly type: 'unreadable' };

const ReadySchema = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  tools: z.array(z.string()),
  /** Where Claude Code got its API key. Missing in older versions. A value of another kind is as good as none. */
  apiKeySource: z.string().optional().catch(undefined),
});

const RetrySchema = z.object({ type: z.literal('system'), subtype: z.literal('api_retry'), attempt: z.int().min(1), max_retries: z.int().min(1) });

const StreamSchema = z.object({
  type: z.literal('stream_event'),
  event: z.discriminatedUnion('type', [
    z.object({ type: z.literal('message_start') }),
    z.object({ type: z.literal('content_block_delta'), delta: z.object({ type: z.literal('text_delta'), text: z.string() }) }),
  ]),
});

const AssistantSchema = z.object({
  type: z.literal('assistant'),
  message: z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() })) }),
  is_api_error_message: z.boolean().optional(),
  /** Claude Code's mark, with an error message. One of another kind still leaves the reply, with the general message. */
  error: z.string().optional().catch(undefined),
});

const ResultSchema = z.object({
  type: z.literal('result'),
  is_error: z.boolean(),
  result: z.string().optional(),
  terminal_reason: z.string().optional().catch(undefined),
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

const LineSchema = z.union([ReadySchema, RetrySchema, StreamSchema, AssistantSchema, ResultSchema, LimitSchema]);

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
      const source = parsed.apiKeySource;
      return { type: 'ready', tools: parsed.tools, usesKey: source !== undefined && !SIGN_IN_SOURCES.has(source) };
    }
    case 'stream_event':
      return parsed.event.type === 'message_start' ? { type: 'begin' } : { type: 'piece', text: parsed.event.delta.text };
    case 'assistant': {
      // Not a reply. The end of the request says the same, in words.
      if (parsed.is_api_error_message) return parsed.error === undefined ? null : { type: 'failure', mark: parsed.error };
      const text = parsed.message.content.map((block) => (block.type === 'text' ? (block.text ?? '') : '')).join('');
      return text.trim() === '' ? null : { type: 'text', text };
    }
    case 'result': {
      const reason = parsed.terminal_reason;
      return { type: 'end', isError: parsed.is_error, text: parsed.result ?? '', ...(reason !== undefined && { reason }) };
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
