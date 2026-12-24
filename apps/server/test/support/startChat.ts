import { cp } from 'node:fs/promises';
import { createFakeClaude, type FakeClaude } from '../../../../test/fake-claude/createFakeClaude';
import type { Scenario } from '../../../../test/fake-claude/scenario';
import type { ServerLimits } from '../../src/limits';
import { Client } from './client';
import { startTestServer, temporaryFolder, type TestServer } from './testServer';

/** With a subscription, unless it says otherwise. */
export type Conversation = Omit<Scenario, 'signIn'> & Partial<Pick<Scenario, 'signIn'>>;

export interface Chat {
  readonly dataDir: string;
  readonly claude: FakeClaude;
  readonly server: TestServer;
  /** Connected for "project-one". */
  readonly client: Client;
  readonly imitate: (scenario: Conversation) => Promise<void>;
  /** A server with the same conversations and the same Claude, and a new client for it. This one is stopped first. */
  restart(): Promise<Chat>;
  /** The same, but with what is on the disk right now, as if the computer had lost its power. */
  restartAfterCrash(): Promise<Chat>;
}

/** A server with a Claude that answers like this. Smaller limits than the real ones are kept over restarts. */
export async function startChat(scenario: Conversation = {}, limits?: Partial<ServerLimits>, skillsFolder?: string): Promise<Chat> {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', ...scenario });
  return openChat(await temporaryFolder(), claude, limits, skillsFolder);
}

export async function openChat(dataDir: string, claude: FakeClaude, limits?: Partial<ServerLimits>, skillsFolder?: string): Promise<Chat> {
  const server = await startTestServer({ dataDir, claude: claude.program, ...(limits && { limits }), ...(skillsFolder !== undefined && { skillsFolder }) });
  return {
    dataDir,
    claude,
    server,
    client: await Client.connect(server),
    imitate: (scenario) => claude.imitate({ signIn: 'subscription', ...scenario }),
    async restart() {
      await server.close();
      return openChat(dataDir, claude, limits, skillsFolder);
    },
    async restartAfterCrash() {
      const copy = await temporaryFolder();
      await cp(dataDir, copy, { recursive: true });
      await claude.crash();
      return openChat(copy, claude, limits, skillsFolder);
    },
  };
}

/** How many of its processes are running now. */
export async function runningClaudes(claude: FakeClaude): Promise<number> {
  return (await claude.running()).length;
}
