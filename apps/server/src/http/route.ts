import type { IncomingMessage, ServerResponse } from 'node:http';

export interface Exchange {
  readonly url: URL;
  /** What the address has in the place of ":id". Empty if the route has none. */
  readonly id: string;
  readonly request: IncomingMessage;
  readonly body: Buffer;
  readonly response: ServerResponse;
}

export interface Route {
  readonly method: string;
  /** ":id" stands for any one part of the address. */
  readonly path: string;
  readonly handle: (exchange: Exchange) => void | Promise<void>;
}

export function findRoute(routes: readonly Route[], method: string | undefined, path: string): { route: Route; id: string } | undefined {
  for (const route of routes) {
    const id = route.method === method ? matchPath(route.path, path) : undefined;
    if (id !== undefined) return { route, id };
  }
  return undefined;
}

function matchPath(pattern: string, path: string): string | undefined {
  const expected = pattern.split('/');
  const given = path.split('/');
  if (given.length !== expected.length) return undefined;
  let id = '';
  for (const [index, part] of given.entries()) {
    if (expected[index] === ':id') id = part;
    else if (expected[index] !== part) return undefined;
  }
  return id;
}
