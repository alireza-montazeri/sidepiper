import { createServer } from 'node:http';
import { loadAccessKey } from './accessKey';
import { answerRequest } from './http/answerRequest';
import { listen, type ListeningAddress } from './http/listen';
import type { ServerOptions } from './options';
import { eventsRoute } from './routes/events';
import { healthRoute } from './routes/health';

export interface RunningServer extends ListeningAddress {
  /** Ends every connection at once, open event streams included. */
  close(): Promise<void>;
}

export async function startServer({ host, port, dataDir }: ServerOptions): Promise<RunningServer> {
  const api = {
    accessKey: loadAccessKey(dataDir),
    routes: [healthRoute(), eventsRoute()],
  };
  const http = createServer((request, response) => void answerRequest(api, request, response));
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
