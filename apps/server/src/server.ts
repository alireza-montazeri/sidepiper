import { createServer } from 'node:http';
import type { ErrorAnswer } from '@sidepiper/protocol';
import { listen, type ListeningAddress } from './http/listen';
import { sendJson } from './http/sendJson';
import type { ServerOptions } from './options';

export interface RunningServer extends ListeningAddress {
  /** Ends every connection at once, open event streams included. */
  close(): Promise<void>;
}

export async function startServer({ host, port }: ServerOptions): Promise<RunningServer> {
  const http = createServer((_request, response) => {
    sendJson(response, 404, { error: 'There is nothing at this address.' } satisfies ErrorAnswer);
  });
  const address = await listen(http, host, port);

  return {
    ...address,
    async close() {
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeAllConnections();
      await closed;
    },
  };
}
