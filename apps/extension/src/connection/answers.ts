import type { IncomingMessage } from 'node:http';
import { ErrorAnswerSchema } from '@sidepiper/protocol';
import { keyRefused, notSidePiper, ProblemError, serverFault, serverOff } from './problems';
import type { ServerAddress } from './serverAddress';

/** What a proxy says when there is nothing behind it. Cloudflare has codes of its own, and 530 is a tunnel that is down. */
const SERVER_OFF = new Set([502, 503, 504, 521, 522, 523, 524, 530]);

/** Far more than any answer needs. It only keeps something that never stops sending from filling the memory. */
const MAX_ANSWER_LENGTH = 1024 * 1024;

/** Throws a ProblemError unless the server agreed to the request. */
export async function requireAccepted(answer: IncomingMessage, server: ServerAddress): Promise<void> {
  const { statusCode: status = 0 } = answer;
  if (status === 200) return;
  if (SERVER_OFF.has(status)) throw new ProblemError(serverOff(server));
  // Only SidePiper's own refusal says something about the key. A router's sign-in page doesn't.
  const isFromSidePiper = ErrorAnswerSchema.safeParse(await readJson(answer)).success;
  if (isFromSidePiper && status === 401) throw new ProblemError(keyRefused());
  if (isFromSidePiper && status >= 500) throw new ProblemError(serverFault(server));
  throw new ProblemError(notSidePiper(server));
}

/** Returns undefined for anything that isn't JSON. */
export async function readJson(answer: IncomingMessage): Promise<unknown> {
  let text = '';
  answer.setEncoding('utf8');
  for await (const part of answer as AsyncIterable<string>) {
    text += part;
    if (text.length > MAX_ANSWER_LENGTH) return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
