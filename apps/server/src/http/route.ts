import type { IncomingMessage, ServerResponse } from 'node:http';

export interface Exchange {
  readonly url: URL;
  /** What the address has in the place of ":id". Empty if the route has none. */
  readonly id: string;
  /** What the address has in the place of each ":name", such as ":picture". Still encoded as it was sent. */
  readonly parts: Readonly<Record<string, string>>;
  readonly request: IncomingMessage;
  readonly body: Buffer;
  readonly response: ServerResponse;
}

/** For a route that takes nothing, or a few short fields. */
export const SMALL_BODY_BYTES = 16 * 1024;

/** Who may use a route that the access key doesn't open. */
export interface Guard {
  /** Throws an HttpError for everyone else. Asked before any of the body is kept, so it can only go by the headers. */
  readonly admit: (asking: Pick<Exchange, 'id' | 'request'>) => void;
  /** What a sender of more than maxBytes is told, when it needs other words than a person would. */
  readonly tooLarge?: string;
}

interface AnyRoute {
  readonly method: string;
  /** ":id", or any other name after ":", stands for any one part of the address. */
  readonly path: string;
  /**
   * The most its body may have, just above what an honest client sends, so that a request can't hold more memory than it
   * needs. Only a message with attachments needs MAX_REQUEST_BYTES.
   */
  readonly maxBytes: number;
  readonly handle: (exchange: Exchange) => void | Promise<void>;
}

/** Everything under "/v1/" needs the access key, which is checked before a route is even looked for. */
interface KeyRoute extends AnyRoute {
  readonly path: `/v1/${string}`;
  readonly guard?: undefined;
}

/** Nothing else is checked by itself, so a route anywhere else can't be written without saying who may use it. */
interface GuardedRoute extends AnyRoute {
  readonly guard: Guard;
}

export type Route = KeyRoute | GuardedRoute;

export function findRoute(
  routes: readonly Route[],
  method: string | undefined,
  path: string,
): { route: Route; id: string; parts: Record<string, string> } | undefined {
  for (const route of routes) {
    const parts = route.method === method ? matchPath(route.path, path) : undefined;
    if (parts !== undefined) return { route, id: parts.id ?? '', parts };
  }
  return undefined;
}

function matchPath(pattern: string, path: string): Record<string, string> | undefined {
  const expected = pattern.split('/');
  const given = path.split('/');
  if (given.length !== expected.length) return undefined;
  const parts: Record<string, string> = {};
  for (const [index, part] of given.entries()) {
    const wanted = expected[index] ?? '';
    if (wanted.startsWith(':')) parts[wanted.slice(1)] = part;
    else if (wanted !== part) return undefined;
  }
  return parts;
}
