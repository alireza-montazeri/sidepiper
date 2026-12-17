import { AccessKeySchema } from '@sidepiper/protocol';
import { keyMalformed, keyMissing, ProblemError, type Problem } from './problems';
import { readServerAddress, type ServerAddress } from './serverAddress';

/** Where to connect, and the key for it. Both have been checked, so they can be sent. */
export interface Login {
  readonly server: ServerAddress;
  readonly key: string;
}

/** Reads what the user typed, or says what is wrong with it. */
export function readLogin(address: string, key: string): Login | Problem {
  try {
    return { server: readServerAddress(address), key: readAccessKey(key) };
  } catch (error) {
    if (error instanceof ProblemError) return error.problem;
    throw error;
  }
}

function readAccessKey(typed: string): string {
  const text = typed.trim();
  if (text === '') throw new ProblemError(keyMissing());
  const key = AccessKeySchema.safeParse(text);
  if (!key.success) throw new ProblemError(keyMalformed());
  return key.data;
}
