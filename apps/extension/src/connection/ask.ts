import { once } from 'node:events';
import { ClientRequest, type IncomingMessage } from 'node:http';
import { urlToHttpOptions } from 'node:url';
import type { Login } from './login';

export interface Outgoing {
  readonly method?: 'GET' | 'POST' | 'DELETE';
  /** Sent as JSON. */
  readonly body?: object;
  /** Told how many bytes the body has, before it is sent. */
  readonly onSending?: (bytes: number) => void;
}

/**
 * Sends one request and waits until the answer starts. It goes to this computer only: to the server itself, or into the
 * SSH connection to it. A redirect is never followed, so the key stays with this server.
 */
export async function ask({ url, key }: Login, path: string, signal: AbortSignal, { method = 'GET', body, onSending }: Outgoing = {}): Promise<IncomingMessage> {
  const content = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  if (content) onSending?.(content.length);
  // Not "request", which VS Code replaces with its own: that one follows the user's proxy settings, and a proxy could read
  // the key.
  const outgoing = new ClientRequest({
    ...urlToHttpOptions(new URL(url + path)),
    method,
    agent: false,
    signal,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(content && { 'Content-Type': 'application/json', 'Content-Length': content.length }),
    },
  });
  const answered = once(outgoing, 'response') as Promise<[IncomingMessage]>;
  outgoing.end(content);
  const [answer] = await answered;
  // From here on, whoever reads the answer is told about a lost connection.
  outgoing.on('error', () => undefined);
  return answer;
}
