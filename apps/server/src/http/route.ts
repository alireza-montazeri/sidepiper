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

export interface Route {
  readonly method: string;
  /** ":id", or any other name after ":", stands for any one part of the address. */
  readonly path: string;
  readonly handle: (exchange: Exchange) => void | Promise<void>;
}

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
