import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { loadAccessKey } from './accessKey';
import { ClaudeStatusCheck } from './claude/claudeStatus';
import { SkillList } from './claude/skillList';
import { closeDataFolder } from './dataFolder';
import { EventStreams } from './events/eventStreams';
import { answerRequest } from './http/answerRequest';
import { limitConnections, serverOptions } from './http/connections';
import { HeldBytes } from './http/heldBytes';
import { listen, type ListeningAddress } from './http/listen';
import { SERVER_LIMITS } from './limits';
import type { ServerOptions } from './options';
import { eventsRoute } from './routes/events';
import { healthRoute } from './routes/health';
import { mcpRoutes } from './routes/mcp';
import { sessionRoutes } from './routes/sessions';
import { toolResultsRoute } from './routes/toolResults';
import { Sessions } from './sessions/sessions';
import { VERSION } from './version';

export interface RunningServer extends ListeningAddress {
  readonly events: EventStreams;
  /** Ends every connection at once, open event streams included. */
  close(): Promise<void>;
}

/** Claude runs on this machine. An address that means "every network" can't be reached as such everywhere. */
function onThisMachine(url: string): string {
  return url.replace('//0.0.0.0:', '//127.0.0.1:').replace('//[::]:', '//[::1]:');
}

export async function startServer({ host, port, socket, dataDir, claude, skillsFolder, ...options }: ServerOptions): Promise<RunningServer> {
  const limits = { ...SERVER_LIMITS, ...options.limits };
  const claudeStatus = new ClaudeStatusCheck(claude, dataDir);
  const skillList = new SkillList({ program: claude, dataDir, skillsFolder });
  const events = new EventStreams(limits);
  const accessKey = loadAccessKey(dataDir);
  closeDataFolder(dataDir);
  let toolAddress = '';
  const sessions = new Sessions({
    program: claude,
    dataDir,
    publish: (project, event) => {
      events.publish(project, event);
    },
    toolAddress: () => toolAddress,
    idleClaudes: limits.idleClaudes,
    maxSteps: limits.steps,
  });
  const routes = [healthRoute(claudeStatus, skillList), eventsRoute(events, sessions), ...sessionRoutes(sessions, skillList, limits, [dataDir, homedir()]), toolResultsRoute(sessions), ...mcpRoutes(sessions, VERSION)];
  const http = createServer(serverOptions(limits), (request, response) => void answerRequest({ accessKey, routes, isOverLimit, held }, request, response));
  const isOverLimit = limitConnections(http, limits);
  const held = new HeldBytes(limits);
  const address = await listen(http, { host, port, socket });
  toolAddress = onThisMachine(address.url);

  return {
    ...address,
    events,
    async close() {
      claudeStatus.stop();
      skillList.stop();
      events.stop();
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeAllConnections();
      await Promise.all([closed, sessions.close()]);
    },
  };
}
