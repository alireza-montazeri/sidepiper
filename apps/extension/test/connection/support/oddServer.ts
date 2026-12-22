import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { AddressInfo, Server as NetServer } from 'node:net';
import { PROTOCOL_VERSION, type Health } from '@sidepiper/protocol';
import { onTestFinished } from 'vitest';
import { SELF_SIGNED } from './certificate';

export interface OddServer {
  readonly url: string;
  /** Everything it was asked, in order. */
  readonly requests: { readonly path: string | undefined; readonly headers: IncomingHttpHeaders }[];
}

/** A server that answers whatever the test wants. It stops when the test ends. */
export async function startOddServer(answer: RequestListener, { encrypted = false } = {}): Promise<OddServer> {
  const requests: OddServer['requests'] = [];
  const listener: RequestListener = (request, response) => {
    requests.push({ path: request.url, headers: request.headers });
    answer(request, response);
  };
  const server: Server = encrypted ? createSecureServer(SELF_SIGNED, listener) : createServer(listener);
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  return { url: `${encrypted ? 'https' : 'http'}://${await listenOnFreePort(server)}`, requests };
}

/** Returns the address without "http://" in front. */
export async function listenOnFreePort(server: NetServer): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Answers every request the same way. */
export function always(status: number, body: string, headers: Record<string, string> = {}): RequestListener {
  return (_request, response) => response.writeHead(status, headers).end(body);
}

/** Answers health properly, and the event stream the way the test wants. */
export function withEvents(events: RequestListener, health: RequestListener = always(200, JSON.stringify(HEALTHY))): RequestListener {
  return (request, response) => {
    (request.url === '/v1/health' ? health : events)(request, response);
  };
}

export const HELLO = `data: ${JSON.stringify({ type: 'hello', sessions: [], unansweredCallIds: [] })}\n\n`;

/** Starts a stream as it should, and leaves it open. */
export const sayHello: RequestListener = (_request, response) => {
  response.write(HELLO);
};

export const HEALTHY: Health = {
  name: 'sidepiper',
  version: '0.1.0',
  protocol: PROTOCOL_VERSION,
  models: ['haiku'],
  claude: { state: 'signedIn', version: '2.1.351', billing: 'subscription' },
};
