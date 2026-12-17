import { once } from 'node:events';
// VS Code adds the user's proxy and certificate settings to "http" and "https" only. The same modules with "node:" in
// front stay without them.
import http, { type IncomingMessage } from 'http';
import https from 'https';
import { VERSION } from '../version';
import type { Login } from './login';

/** Sends one request and waits until the answer starts. A redirect is never followed, so the key stays with this server. */
export async function ask({ server, key }: Login, path: string, signal: AbortSignal): Promise<IncomingMessage> {
  const { request } = server.url.startsWith('https:') ? https : http;
  const outgoing = request(server.url + path, {
    agent: false,
    signal,
    headers: {
      Authorization: `Bearer ${key}`,
      // Cloudflare challenges requests that don't say what they come from.
      'User-Agent': `SidePiper/${VERSION}`,
    },
  });
  const answered = once(outgoing, 'response') as Promise<[IncomingMessage]>;
  outgoing.end();
  const [answer] = await answered;
  // From here on, whoever reads the answer is told about a lost connection.
  outgoing.on('error', () => undefined);
  return answer;
}
