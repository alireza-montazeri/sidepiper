import * as z from 'zod';
import { parseJson } from '../parseJson';

/** What SidePiper needs to know from a line that Claude printed. */
export type ClaudeOutput =
  /** Comes after every message, before that message goes to Anthropic. */
  | { readonly type: 'ready'; readonly tools: readonly string[] }
  /** Claude starts to write. A text that is still open was lost with a connection, and will come again. */
  | { readonly type: 'begin' }
  /** The next piece of a text. */
  | { readonly type: 'piece'; readonly text: string }
  /** A whole text, after all of its pieces. */
  | { readonly type: 'text'; readonly text: string }
  /** Claude is done with the request. Stopping it counts as an error too. What Claude says about it can be missing. */
  | { readonly type: 'end'; readonly isError: boolean; readonly text: string }
  /** Not JSON, or something SidePiper depends on in a shape that it doesn't know. */
  | { readonly type: 'unreadable' };

const ReadySchema = z.object({ type: z.literal('system'), subtype: z.literal('init'), tools: z.array(z.string()) });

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
});

const ResultSchema = z.object({ type: z.literal('result'), is_error: z.boolean(), result: z.string().optional() });

const LineSchema = z.union([ReadySchema, StreamSchema, AssistantSchema, ResultSchema]);

const AnyLineSchema = z.object({ type: z.string(), subtype: z.unknown().optional() });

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
    case 'system':
      return { type: 'ready', tools: parsed.tools };
    case 'stream_event':
      return parsed.event.type === 'message_start' ? { type: 'begin' } : { type: 'piece', text: parsed.event.delta.text };
    case 'assistant': {
      // Not a reply. The end of the request says the same.
      if (parsed.is_api_error_message) return null;
      const text = parsed.message.content.map((block) => (block.type === 'text' ? (block.text ?? '') : '')).join('');
      return text.trim() === '' ? null : { type: 'text', text };
    }
    case 'result':
      return { type: 'end', isError: parsed.is_error, text: parsed.result ?? '' };
    case undefined: {
      const unknown = AnyLineSchema.safeParse(json).data;
      return !unknown || isNeeded(unknown) ? { type: 'unreadable' } : null;
    }
  }
}
