import { AccessKeySchema } from '@sidepiper/protocol';
import { keyMalformed, keyMissing, ProblemError, type Problem } from './problems';
import { readServerAddress, type ServerAddress } from './serverAddress';

/** Where to send requests to, and the key for it. Both have been checked. */
export interface Login {
  /** Always on this computer: the server itself, or the end of an SSH connection to it. Has no slash at the end. */
  readonly url: string;
  readonly key: string;
  readonly server: ServerAddress;
}

/** What the user typed, once it has been checked. */
export interface Entered {
  readonly server: ServerAddress;
  /** Null for a server behind SSH, which gives the key itself each time SidePiper connects. */
  readonly login: Login | null;
}

/** Reads what the user typed, or says what is wrong with it. */
export function readEntered(address: string, key: string | null): Entered | Problem {
  try {
    const server = readServerAddress(address);
    return { server, login: server.ssh ? null : { url: server.address, key: readAccessKey(key ?? ''), server } };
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
