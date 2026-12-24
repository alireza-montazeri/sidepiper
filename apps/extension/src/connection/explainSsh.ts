import {
  noAnswer,
  serverNotFound,
  sshFailed,
  sshHostChanged,
  sshHostUnknown,
  sshRefused,
  sshSignInRefused,
  type Problem,
} from './problems';
import type { ServerAddress } from './serverAddress';

/**
 * What the ssh program says when it can't connect, in the words of OpenSSH, which it has in English only. The first that
 * fits counts, so what says more comes first. Its own words are never shown: they name files, keys and accounts.
 */
const COMPLAINTS: readonly (readonly [RegExp, (server: ServerAddress) => Problem])[] = [
  [/HOST IDENTIFICATION HAS CHANGED/, sshHostChanged],
  [/Host key verification failed/, sshHostUnknown],
  [/Could not resolve hostname/, serverNotFound],
  [/Permission denied \(|Too many authentication failures/, sshSignInRefused],
  [/Connection refused/, sshRefused],
  [/timed out|not responding|No route to host|Network is (?:unreachable|down)|Host is down|Connection (?:closed|reset)/, noAnswer],
];

/** Why the ssh program ended before there was a connection, or lost it. */
export function explainSsh(complaints: string, server: ServerAddress): Problem {
  return (COMPLAINTS.find(([words]) => words.test(complaints))?.[1] ?? sshFailed)(server);
}
