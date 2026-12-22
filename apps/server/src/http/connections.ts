import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';

export interface ConnectionLimits {
  /** Time for the headers of a request to arrive. */
  readonly headersMs: number;
  /** Time for a whole request to arrive. The largest takes this long at 0.7 Mbit/s ([D-53] in DESIGN). */
  readonly requestMs: number;
  /** Time a connection may be quiet both ways. Answers that wait by design are left out of it. */
  readonly idleMs: number;
  /** How often Node.js looks at the first two times. A request may get up to this much more. */
  readonly checkEveryMs: number;
  /** Open connections. Past it a request is refused in words, and past twice as many a connection is closed at once. */
  readonly connections: number;
}

/** In Node.js's own words, because it reads the options when the server is made. */
export function serverOptions({ headersMs, requestMs, checkEveryMs }: ConnectionLimits) {
  return { headersTimeout: headersMs, requestTimeout: requestMs, connectionsCheckingInterval: checkEveryMs };
}

/**
 * Someone without the key can still open connections and send slowly. Each one costs the server memory and a file,
 * so they are limited in number and in time. Returns whether a request came on a connection over the limit.
 */
export function limitConnections(http: Server, { idleMs, connections }: ConnectionLimits): (request: IncomingMessage) => boolean {
  const open = new Set<Socket>();
  const overLimit = new WeakSet<Socket>();
  http.maxConnections = 2 * connections;
  // Without a listener for it, Node.js closes a connection that is quiet for this long.
  http.setTimeout(idleMs);
  http.on('connection', (socket: Socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
    if (open.size > connections) overLimit.add(socket);
  });
  return (request) => overLimit.has(request.socket);
}

/** For an answer that waits as long as it takes: an event stream, or a tool call that waits for the user, up to a day. */
export function waitWithoutLimit(request: IncomingMessage): void {
  request.socket.setTimeout(0);
}
