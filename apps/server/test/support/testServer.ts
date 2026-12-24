import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import type { ServerOptions } from '../../src/options';
import { startServer, type RunningServer } from '../../src/server';

/** What someone needs to use a server. */
export interface Access {
  readonly url: string;
  /** Read from the key file, as the owner would. */
  readonly key: string;
}

export interface TestServer extends RunningServer, Access {}

/** An empty folder that is deleted when the test ends. */
export async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'sidepiper-test-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));
  return folder;
}

/** A real server, on a free port unless a test names one. It is stopped when the test ends. Unless a test brings a fake Claude, there is none. */
export async function startTestServer(options: Partial<Pick<ServerOptions, 'port' | 'dataDir' | 'claude' | 'skillsFolder' | 'limits'>> = {}): Promise<TestServer> {
  const dataDir = options.dataDir ?? (await temporaryFolder());
  const claude = options.claude ?? { command: join(dataDir, 'no-claude-here'), args: [] };
  const server = await startServer({ host: '127.0.0.1', port: options.port ?? 0, dataDir, claude, skillsFolder: options.skillsFolder ?? join(dataDir, 'no-skills-here'), ...(options.limits && { limits: options.limits }) });
  onTestFinished(() => server.close());
  return { ...server, key: await keyIn(dataDir) };
}

export async function keyIn(dataDir: string): Promise<string> {
  return (await readFile(join(dataDir, 'access-key'), 'utf8')).trim();
}
