import type { IncomingMessage } from 'node:http';
import { MAX_REQUEST_BYTES } from '@sidepiper/protocol';

/** Enough for anyone who went over the limit by mistake. More than this only wastes the server's bandwidth. */
const MAX_DISCARDED_BYTES = 4 * MAX_REQUEST_BYTES;

/** There is nobody left to answer: the client went away, or sent so much that it was cut off. */
export class ConnectionLost extends Error {}

/** Reads a request to its end and says how many bytes it had. Keeps none of it if nobody wants it or it is too large. */
export async function readBody(request: IncomingMessage, { keep }: { keep: boolean }): Promise<{ size: number; body: Buffer }> {
  let size = 0;
  let kept: Buffer[] = [];
  try {
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (keep && size <= MAX_REQUEST_BYTES) kept.push(chunk);
      else kept = [];
      // Leaving the loop is not enough: it gives up the request, but leaves the connection open.
      if (size > MAX_DISCARDED_BYTES) request.destroy();
    }
  } catch (cause) {
    throw new ConnectionLost('The request ended early.', { cause });
  }
  return { size, body: Buffer.concat(kept) };
}
