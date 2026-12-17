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
  /** Claude is done with the request. Stopping it counts as an error too. */
  | { readonly type: 'end'; readonly isError: boolean };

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
});

const ResultSchema = z.object({ type: z.literal('result'), is_error: z.boolean() });

const LineSchema = z.union([ReadySchema, StreamSchema, AssistantSchema, ResultSchema]);

/** Returns null for everything SidePiper has no use for. Claude Code prints a lot more, and adds to it with every version. */
export function readClaudeOutput(line: string): ClaudeOutput | null {
  const parsed = LineSchema.safeParse(parseJson(line)).data;
  switch (parsed?.type) {
    case 'system':
      return { type: 'ready', tools: parsed.tools };
    case 'stream_event':
      return parsed.event.type === 'message_start' ? { type: 'begin' } : { type: 'piece', text: parsed.event.delta.text };
    case 'assistant': {
      const text = parsed.message.content.map((block) => (block.type === 'text' ? (block.text ?? '') : '')).join('');
      return text.trim() === '' ? null : { type: 'text', text };
    }
    case 'result':
      return { type: 'end', isError: parsed.is_error };
    case undefined:
      return null;
  }
}
