import { noAnswer, nothingListening, notSidePiper, unreachable, type Problem } from './problems';
import type { ServerAddress } from './serverAddress';

/** Turns an error from the network into something the user can act on. */
export function explainFailure(error: unknown, server: ServerAddress): Problem {
  const { code = '' } = error as Partial<NodeJS.ErrnoException>;
  switch (code) {
    case 'ECONNREFUSED':
      return nothingListening(server);
    case 'ECONNRESET':
    case 'EPIPE':
    case 'ETIMEDOUT':
      return noAnswer(server);
  }
  return code.startsWith('HPE_') ? notSidePiper(server) : unreachable(server);
}
