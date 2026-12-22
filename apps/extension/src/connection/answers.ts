import type { IncomingMessage } from 'node:http';
import { ErrorAnswerSchema } from '@sidepiper/protocol';
import { splitFirstSentence } from '../text/sentences';
import { visible } from '../text/visible';
import { parseJson } from './parseJson';
import { keyRefused, notSidePiper, ProblemError, serverFault, serverOff, uploadTooSlow, type Problem } from './problems';
import type { ServerAddress } from './serverAddress';

/** What a proxy says when there is nothing behind it. Cloudflare has codes of its own, and 530 is a tunnel that is down. */
const SERVER_OFF = new Set([502, 503, 504, 521, 522, 523, 524, 530]);

/** SidePiper refuses with these, and says why in words for the user. */
const EXPLAINED = new Set([400, 404, 409, 413, 429]);

/** Far more than most answers need. It only keeps something that never stops sending from filling the memory. */
const MAX_ANSWER_LENGTH = 1024 * 1024;

/** The server refused, and said why. */
export class RefusedError extends ProblemError {
  constructor(
    readonly status: number,
    text: string,
  ) {
    super(inWords(text));
  }
}

/** Something that isn't SidePiper answered, such as a firewall or a sign-in page in front of the server. */
export class StrangerError extends ProblemError {
  constructor(
    readonly status: number,
    problem: Problem,
  ) {
    super(problem);
  }
}

/** Throws a ProblemError unless the server agreed to the request. */
export async function requireAccepted(answer: IncomingMessage, server: ServerAddress): Promise<void> {
  const { statusCode: status = 0 } = answer;
  if (status === 200) return;
  if (SERVER_OFF.has(status)) throw new ProblemError(serverOff(server));
  if (status === 408) throw new ProblemError(uploadTooSlow());
  // Only SidePiper's own refusal says something about the key. A router's sign-in page doesn't.
  const refusal = ErrorAnswerSchema.safeParse(await readJson(answer));
  if (refusal.success && status === 401) throw new ProblemError(keyRefused());
  if (refusal.success && status >= 500) throw new ProblemError(serverFault(server));
  if (refusal.success && EXPLAINED.has(status)) throw new RefusedError(status, refusal.data.error);
  throw new StrangerError(status, notSidePiper(server));
}

/** Returns undefined for anything that isn't JSON, or is longer than this. */
export async function readJson(answer: IncomingMessage, maxLength = MAX_ANSWER_LENGTH, onPart?: () => void): Promise<unknown> {
  let text = '';
  answer.setEncoding('utf8');
  for await (const part of answer as AsyncIterable<string>) {
    text += part;
    if (text.length > maxLength) return undefined;
    onPart?.();
  }
  return parseJson(text);
}

/** The server's words say what happened, then what to do. They show as SidePiper's own, so nothing in them may hide. */
function inWords(text: string): Problem {
  const { first, rest } = splitFirstSentence(visible(text));
  // The server refuses only what the user asked for, such as a message too large, or a fifth conversation at once.
  return { summary: first, nextStep: rest, field: null, actor: 'user', kind: 'refused' };
}
