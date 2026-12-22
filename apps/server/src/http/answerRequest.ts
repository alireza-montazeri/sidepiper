import type { IncomingMessage, ServerResponse } from 'node:http';
import { MAX_REQUEST_BYTES, type ErrorAnswer } from '@sidepiper/protocol';
import { HttpError } from './httpError';
import { ConnectionLost, readBody } from './readBody';
import { requireSecret } from './requireSecret';
import { findRoute, type Exchange, type Route } from './route';
import { sendJson } from './sendJson';

/** Only there because an address can't be read without one. */
const THIS_SERVER = 'http://server';

export interface Api {
  readonly accessKey: string;
  readonly routes: readonly Route[];
  /** The request came on a connection past the limit. */
  readonly isOverLimit: (request: IncomingMessage) => boolean;
}

export async function answerRequest(api: Api, request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const { route, ...received } = await receive(api, request);
    await route.handle({ ...received, request, response });
  } catch (error) {
    if (error instanceof ConnectionLost) return;
    const { status, message } = asHttpError(error);
    if (response.headersSent) response.destroy();
    else {
      // A connection past the limit is let go of as soon as it has its answer.
      if (api.isOverLimit(request)) response.setHeader('Connection', 'close');
      sendJson(response, status, { error: message } satisfies ErrorAnswer);
    }
  }
}

/**
 * Checks the key before anything else, so that nobody without it can learn which addresses exist. Nothing that is sent is
 * kept before the sender may use the route, or strangers could fill the memory. Even a refusal waits until the whole
 * request has arrived, because a client that is still sending never sees the answer.
 */
async function receive({ accessKey, routes, isOverLimit }: Api, request: IncomingMessage): Promise<Pick<Exchange, 'url' | 'id' | 'parts' | 'body'> & { route: Route }> {
  let url: URL;
  let found: ReturnType<typeof findRoute>;
  try {
    if (isOverLimit(request)) {
      throw new HttpError(429, 'The SidePiper server has too many connections open right now. Wait a minute, then try again.');
    }
    url = parseAddress(request.url);
    if (isApiPath(url.pathname)) requireSecret(request, accessKey);
    found = findRoute(routes, request.method, url.pathname);
    found?.route.guard?.admit({ id: found.id, request });
  } catch (refusal) {
    await readBody(request, { keepUpTo: 0 });
    throw refusal;
  }
  const limit = found?.route.guard?.maxBytes ?? MAX_REQUEST_BYTES;
  const { size, body } = await readBody(request, { keepUpTo: found ? limit : 0 });
  if (size > limit) {
    const what = limit === MAX_REQUEST_BYTES ? ', including attachments' : '';
    throw new HttpError(413, found?.route.guard?.tooLarge ?? `That is too large to send. The limit is ${limit / 1024 / 1024} MB${what}. Send less at once.`);
  }
  if (!found) throw new HttpError(404, 'There is nothing at this address. Check the server address.');
  return { url, body, ...found };
}

function parseAddress(address = ''): URL {
  // "//name/path" and "/\\name/path" would be read as a different server, and "//" can't be read at all.
  const url = address.startsWith('/') && URL.canParse(address, THIS_SERVER) ? new URL(address, THIS_SERVER) : undefined;
  // Reading turns "/v1/..\\mcp/x" into "/mcp/x", and "%2e" into ".". Whatever the address leads to, it must be what was sent.
  if (url?.origin !== THIS_SERVER || `${url.pathname}${url.search}` !== address) {
    throw new HttpError(400, "That address isn't valid. Check the server address.");
  }
  return url;
}

function isApiPath(path: string): boolean {
  return path === '/v1' || path.startsWith('/v1/');
}

function asHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  // Only the stack. An error's other fields can hold parts of the request, and those must not reach a log.
  console.error(error instanceof Error ? error.stack : 'A request failed without saying why.');
  return new HttpError(500, 'Something went wrong on the SidePiper server. Try again. If it happens again, look at what the server printed.');
}
