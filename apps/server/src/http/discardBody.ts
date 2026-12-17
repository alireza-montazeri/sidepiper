import type { IncomingMessage } from 'node:http';
import { MAX_REQUEST_BYTES } from '@sidepiper/protocol';

/** Enough for anyone who went over the limit by mistake. More than this only wastes the server's bandwidth. */
const MAX_DISCARDED_BYTES = 4 * MAX_REQUEST_BYTES;

/** There is nobody left to answer: the client went away, or sent so much that it was cut off. */
export class ConnectionLost extends Error {}

/** Reads a request to its end without keeping any of it, and says how many bytes it had. */
export async function discardBody(request: IncomingMessage): Promise<number> {
  let size = 0;
  try {
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      // Leaving the loop is not enough: it gives up the request, but leaves the connection open.
      if (size > MAX_DISCARDED_BYTES) request.destroy();
    }
  } catch (cause) {
    throw new ConnectionLost('The request ended early.', { cause });
  }
  return size;
}
