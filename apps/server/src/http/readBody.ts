import type { IncomingMessage } from 'node:http';
import { MAX_REQUEST_BYTES } from '@sidepiper/protocol';
import type { HeldBytes } from './heldBytes';

/** Enough for anyone who went over the limit by mistake. More than this only wastes the server's bandwidth. */
const MAX_DISCARDED_BYTES = 4 * MAX_REQUEST_BYTES;

/** There is nobody left to answer: the client went away, or sent so much that it was cut off. */
export class ConnectionLost extends Error {}

export interface Received {
  readonly size: number;
  readonly body: Buffer;
  /** Nothing was kept, because all requests together already hold as much as they may. */
  readonly refused: boolean;
  /** Gives back the room that the body takes among all requests. */
  readonly release: () => void;
}

/**
 * Reads a request to its end and says how many bytes it had. Keeps none of it if it has more than `keepUpTo`, so 0 keeps
 * nothing, nor if `held` has no room for it. A request that says how large it is takes all of its room at once, so that
 * many of them arriving together don't each get part of it and all fail.
 */
export async function readBody(request: IncomingMessage, { keepUpTo, held }: { keepUpTo: number; held?: HeldBytes }): Promise<Received> {
  let size = 0;
  let kept: Buffer[] = [];
  let holding = 0;
  let refused = false;
  const letGo = () => {
    held?.give(holding);
    holding = 0;
    kept = [];
  };
  const declared = Number(request.headers['content-length']);
  if (held && Number.isSafeInteger(declared) && declared > 0 && declared <= keepUpTo) {
    if (held.take(declared, 0)) holding = declared;
    else refused = true;
  }
  try {
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (refused || size > keepUpTo) letGo();
      else if (held && size > holding && !held.take(size - holding, holding)) {
        letGo();
        refused = true;
      } else {
        if (held) holding = Math.max(holding, size);
        kept.push(chunk);
      }
      // Leaving the loop is not enough: it gives up the request, but leaves the connection open.
      if (size > MAX_DISCARDED_BYTES) request.destroy();
    }
  } catch (cause) {
    letGo();
    throw new ConnectionLost('The request ended early.', { cause });
  }
  return { size, body: Buffer.concat(kept), refused, release: letGo };
}
