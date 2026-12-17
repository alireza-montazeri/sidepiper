import { createServer } from 'node:http';
import { loadAccessKey } from './accessKey';
import { ClaudeStatusCheck } from './claude/claudeStatus';
import { EventStreams } from './events/eventStreams';
import { answerRequest } from './http/answerRequest';
import { listen, type ListeningAddress } from './http/listen';
import type { ServerOptions } from './options';
import { eventsRoute } from './routes/events';
import { healthRoute } from './routes/health';

export interface RunningServer extends ListeningAddress {
  readonly events: EventStreams;
  /** Ends every connection at once, open event streams included. */
  close(): Promise<void>;
}

export async function startServer({ host, port, dataDir, claude }: ServerOptions): Promise<RunningServer> {
  const claudeStatus = new ClaudeStatusCheck(claude, dataDir);
  const events = new EventStreams();
  const api = {
    accessKey: loadAccessKey(dataDir),
    routes: [healthRoute(claudeStatus), eventsRoute(events)],
  };
  const http = createServer((request, response) => void answerRequest(api, request, response));
  const address = await listen(http, host, port);

  return {
    ...address,
    events,
    async close() {
      claudeStatus.stop();
      events.stop();
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeAllConnections();
      await closed;
    },
  };
}
