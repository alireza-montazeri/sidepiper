import { once } from 'node:events';
import { request, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { text } from 'node:stream/consumers';

const MB = 1024 * 1024;

export interface Upload {
  readonly isAnswered: () => boolean;
  /** Sends the last byte, and waits for the answer. */
  readonly finish: () => Promise<{ status: number | undefined; body: string }>;
  /** The sender goes away in the middle. */
  readonly breakOff: () => void;
}

/**
 * Sends all of a request but its last byte, and waits until the network has taken it. Its size is declared, unless
 * `declared` is false.
 */
export async function startUpload(url: string, method: string, headers: OutgoingHttpHeaders, size: number, declared = true): Promise<Upload> {
  const sizeHeader = declared ? { 'Content-Length': size } : { 'Transfer-Encoding': 'chunked' };
  const outgoing = request(url, { method, headers: { ...headers, ...sizeHeader }, agent: false });
  const answered = once(outgoing, 'response') as Promise<[IncomingMessage]>;
  // Only so that a test that fails before it finishes the request says why, and nothing else.
  answered.catch(() => undefined);
  let hasAnswer = false;
  outgoing.on('response', () => (hasAnswer = true));
  // The same megabyte each time, so that the sending side needs no memory of its own.
  const piece = Buffer.alloc(MB, ' ');
  for (let left = size - 1; left > 0; left -= piece.length) await new Promise((resolve) => outgoing.write(piece.subarray(0, left), resolve));
  return {
    isAnswered: () => hasAnswer,
    finish: async () => {
      outgoing.end(' ');
      const [answer] = await answered;
      return { status: answer.statusCode, body: await text(answer) };
    },
    breakOff: () => {
      outgoing.destroy();
    },
  };
}
