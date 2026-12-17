import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ErrorAnswer } from '@sidepiper/protocol';
import { HttpError } from './httpError';
import { requireSecret } from './requireSecret';
import type { Route } from './route';
import { sendJson } from './sendJson';

export interface Api {
  readonly accessKey: string;
  readonly routes: readonly Route[];
}

export async function answerRequest(api: Api, request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const url = new URL(request.url ?? '/', 'http://server');
    // Before anything else, so that nobody without the key can learn which addresses exist.
    if (isApiPath(url.pathname)) requireSecret(request, api.accessKey);
    const route = api.routes.find(({ method, path }) => method === request.method && path === url.pathname);
    if (!route) throw new HttpError(404, 'There is nothing at this address. Check the server address.');
    await route.handle({ url, request, response });
  } catch (error) {
    const { status, message } = asHttpError(error);
    if (response.headersSent) response.destroy();
    else sendJson(response, status, { error: message } satisfies ErrorAnswer);
  }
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
