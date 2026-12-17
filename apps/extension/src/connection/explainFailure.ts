import {
  noAnswer,
  notEncrypted,
  nothingListening,
  notSecure,
  notSidePiper,
  serverNotFound,
  unreachable,
  type Problem,
} from './problems';
import type { ServerAddress } from './serverAddress';

/** Turns an error from the network into something the user can act on. */
export function explainFailure(error: unknown, server: ServerAddress): Problem {
  const { code = '', message = '' } = error as Partial<NodeJS.ErrnoException>;
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return serverNotFound(server);
    case 'ECONNREFUSED':
      return nothingListening(server);
    case 'ECONNRESET':
    case 'EHOSTDOWN':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'EPIPE':
    case 'ETIMEDOUT':
      return noAnswer(server);
  }
  if (code.startsWith('HPE_')) return notSidePiper(server);
  // Node.js and VS Code use different encryption libraries, which word this differently.
  if (/wrong.version.number|packet.length.too.long/i.test(`${code} ${message}`)) return notEncrypted(server);
  if (code === 'EPROTO' || /^ERR_(SSL|TLS)_|CERT|SIGNATURE|INVALID_CA|HOSTNAME_MISMATCH/.test(code)) return notSecure(server);
  return unreachable(server);
}
