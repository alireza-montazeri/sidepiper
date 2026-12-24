/**
 * Reads the address of the server. The panel uses it too, to know whether an access key is needed, so nothing here comes
 * from Node.js or VS Code.
 */
import { addressMissing, addressOfWebsite, addressUnusable, addressWithPassword, ProblemError } from './problems';

/** A server that SidePiper can connect to: another computer over SSH, or a program on this one. */
export interface ServerAddress {
  /** The same however it was typed, so that what is kept for this server is found again. */
  readonly address: string;
  /** What the user knows it by, such as "alex@203.0.113.10". */
  readonly name: string;
  /** Null for a server on this computer, which is asked directly because nothing leaves the computer. */
  readonly ssh: SshTarget | null;
}

export interface SshTarget {
  /** A user name and an address, or a name from the user's own SSH settings. */
  readonly destination: string;
  /** Null for the one that SSH takes by itself. */
  readonly port: string | null;
}

const DEFAULT_PORT = '8765';

/**
 * A name may be followed by an address. Neither can start with a dash, which would make it an option of the ssh program,
 * and neither can hold anything that means something to a shell.
 */
const SSH_ADDRESS = /^(?<user>[a-z\d_][\w.+-]*@)?(?<host>[a-z\d_][\w.-]*|\[[\da-f:.]+\])(?::(?<port>[1-9]\d{0,4}))?$/i;

/** Throws a ProblemError, for the user, if it can't be an address. */
export function readServerAddress(typed: string): ServerAddress {
  const text = tidy(typed);
  if (text === '') throw new ProblemError(addressMissing());
  if (withoutPassword(text) !== text) throw new ProblemError(addressWithPassword());
  const direct = onThisComputer(text);
  if (direct) return { address: direct.origin, name: direct.host, ssh: null };
  if (/^https?:/i.test(text)) throw new ProblemError(addressOfWebsite());

  const { user = '', host, port } = SSH_ADDRESS.exec(text.replace(/^ssh:\/\//i, ''))?.groups ?? {};
  if (host === undefined || Number(port ?? 0) > 65_535) throw new ProblemError(addressUnusable());
  const address = `${user}${host}${port === undefined ? '' : `:${port}`}`;
  return { address, name: address, ssh: { destination: user + host.replace(/^\[|\]$/g, ''), port: port ?? null } };
}

/** Whether a server at this address has to be given its access key, because there is no SSH that could fetch it. */
export function needsAccessKey(typed: string): boolean {
  return onThisComputer(tidy(typed)) !== null;
}

/** "alex:secret@my-server.com" is a way to write one, but SidePiper takes and keeps no passwords. */
export function withoutPassword(typed: string): string {
  return typed.replace(/^((?:[a-z][a-z\d+.-]*:\/\/)?[^/@:]*):(?!\/\/).*@/i, '$1@');
}

/** People paste what they type in a terminal. */
function tidy(typed: string): string {
  return typed
    .trim()
    .replace(/^ssh\s+/i, '')
    .replace(/\/+$/, '');
}

/** Null for everything else. A name in front, as in "alex@localhost", means SSH, for example to a system inside this one. */
function onThisComputer(text: string): URL | null {
  if (text === '' || text.includes('@')) return null;
  const url = URL.parse(/^http:\/\//i.test(text) ? text : `http://${text}`);
  if (url?.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
  // Not isThisComputer, which also takes names that only a DNS server points here. The access key goes to this address.
  if (url.hostname !== 'localhost' && url.hostname !== '[::1]' && !/^127\.\d+\.\d+\.\d+$/.test(url.hostname)) return null;
  if (url.port === '') url.port = DEFAULT_PORT;
  return url;
}

/** What the details for support say of an address. The address itself can tell who and where the user is. */
export type AddressKind = 'SSH' | 'this computer' | 'other';

export function kindOfAddress(address: string): AddressKind {
  try {
    return readServerAddress(address).ssh ? 'SSH' : 'this computer';
  } catch {
    return 'other';
  }
}
