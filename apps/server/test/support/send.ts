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
  readonly body?: Buffer;
  /** Drops the connection when it is aborted. */
  readonly signal?: AbortSignal;
}

/** Sends exactly the path and headers given. `fetch` would tidy them first, and the untidy ones are what matters. */
export function send(url: string, path: string, { method = 'GET', headers = {}, body, signal }: Request = {}): Promise<Answer> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    // Without an agent, the request asks for the connection to be closed, as the extension's does.
    const outgoing = request({ hostname, port, path, method, headers, agent: false, ...(signal && { signal }) }, (incoming) => {
      text(incoming).then((received) => {
        resolve({ status: incoming.statusCode, headers: incoming.headers, body: received });
      }, reject);
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

export function bearer(key: string): OutgoingHttpHeaders {
  return { Authorization: `Bearer ${key}` };
}
