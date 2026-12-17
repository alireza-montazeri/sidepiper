import { request, type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import { text } from 'node:stream/consumers';

export interface Answer {
  readonly status: number | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export interface Request {
  readonly method?: string;
  readonly headers?: OutgoingHttpHeaders;
}

/** Sends exactly the path and headers given. `fetch` would tidy them first, and the untidy ones are what matters. */
export function send(url: string, path: string, { method = 'GET', headers = {} }: Request = {}): Promise<Answer> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    // Without an agent, the request asks for the connection to be closed, as the extension's does.
    const outgoing = request({ hostname, port, path, method, headers, agent: false }, (incoming) => {
      text(incoming).then((body) => {
        resolve({ status: incoming.statusCode, headers: incoming.headers, body });
      }, reject);
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

export function bearer(key: string): OutgoingHttpHeaders {
  return { Authorization: `Bearer ${key}` };
}
