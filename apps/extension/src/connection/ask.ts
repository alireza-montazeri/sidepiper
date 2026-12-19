import { once } from 'node:events';
import { ClientRequest, type IncomingMessage } from 'node:http';
import https from 'node:https';
import { urlToHttpOptions } from 'node:url';
import { VERSION } from '../version';
import type { Login } from './login';

export interface Outgoing {
  readonly method?: 'GET' | 'POST' | 'DELETE';
  /** Sent as JSON. */
  readonly body?: object;
  /** Told how many bytes the body has, before it is sent. */
  readonly onSending?: (bytes: number) => void;
}

/**
 * Sends one request and waits until the answer starts. A redirect is never followed, so the key stays with this server.
 * Every request goes through here, because only this keeps the key away from the user's proxy.
 */
export async function ask({ server, key }: Login, path: string, signal: AbortSignal, { method = 'GET', body, onSending }: Outgoing = {}): Promise<IncomingMessage> {
  const content = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  if (content) onSending?.(content.length);
  const options = {
    ...urlToHttpOptions(new URL(server.url + path)),
    method,
    agent: false,
    signal,
    headers: {
      Authorization: `Bearer ${key}`,
      // Cloudflare challenges requests that don't say what they come from.
      'User-Agent': `SidePiper/${VERSION}`,
      ...(content && { 'Content-Type': 'application/json', 'Content-Length': content.length }),
    },
  };
  // VS Code replaces "request" in both modules with its own, which follows the user's proxy and certificate settings. That
  // is right for an encrypted connection. A proxy could read the key in an unencrypted one, so that one goes around it.
  const outgoing = server.url.startsWith('https:') ? https.request(options) : new ClientRequest(options);
  const answered = once(outgoing, 'response') as Promise<[IncomingMessage]>;
  outgoing.end(content);
  const [answer] = await answered;
  // From here on, whoever reads the answer is told about a lost connection.
  outgoing.on('error', () => undefined);
  return answer;
}
