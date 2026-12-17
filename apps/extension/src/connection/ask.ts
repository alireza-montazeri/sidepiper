import { once } from 'node:events';
import { ClientRequest, type IncomingMessage } from 'node:http';
import https from 'node:https';
import { urlToHttpOptions } from 'node:url';
import { VERSION } from '../version';
import type { Login } from './login';

/** Sends one request and waits until the answer starts. A redirect is never followed, so the key stays with this server. */
export async function ask({ server, key }: Login, path: string, signal: AbortSignal): Promise<IncomingMessage> {
  const options = {
    ...urlToHttpOptions(new URL(server.url + path)),
    agent: false,
    signal,
    headers: {
      Authorization: `Bearer ${key}`,
      // Cloudflare challenges requests that don't say what they come from.
      'User-Agent': `SidePiper/${VERSION}`,
    },
  };
  // VS Code replaces "request" in both modules with its own, which follows the user's proxy and certificate settings. That
  // is right for an encrypted connection. A proxy could read the key in an unencrypted one, so that one goes around it.
  const outgoing = server.url.startsWith('https:') ? https.request(options) : new ClientRequest(options);
  const answered = once(outgoing, 'response') as Promise<[IncomingMessage]>;
  outgoing.end();
  const [answer] = await answered;
  // From here on, whoever reads the answer is told about a lost connection.
  outgoing.on('error', () => undefined);
  return answer;
}
