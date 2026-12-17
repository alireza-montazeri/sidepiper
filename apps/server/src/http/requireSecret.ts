import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { HttpError } from './httpError';

/** Lets the request through only if it carries the secret. Every other case gets the same answer. */
export function requireSecret(request: IncomingMessage, secret: string): void {
  const [, given = ''] = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '') ?? [];
  if (!isSame(given, secret)) {
    throw new HttpError(401, 'The access key is missing or not correct. Check it and enter it again.');
  }
}

/** Takes the same time wherever the first difference is. Hashing makes the lengths equal, which the comparison needs. */
function isSame(given: string, secret: string): boolean {
  const hash = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(given), hash(secret));
}
