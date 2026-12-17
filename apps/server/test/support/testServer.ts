import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import type { ServerOptions } from '../../src/options';
import { startServer, type RunningServer } from '../../src/server';

export interface TestServer extends RunningServer {
  /** Read from the key file, as the owner would. */
  readonly key: string;
}

/** An empty folder that is deleted when the test ends. */
export async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'sidepiper-test-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));
  return folder;
}

/** A real server, on a free port unless a test names one. It is stopped when the test ends. Unless a test brings a fake Claude, there is none. */
export async function startTestServer(options: Partial<Pick<ServerOptions, 'port' | 'dataDir' | 'claude'>> = {}): Promise<TestServer> {
  const dataDir = options.dataDir ?? (await temporaryFolder());
  const claude = options.claude ?? { command: join(dataDir, 'no-claude-here'), args: [] };
  const server = await startServer({ host: '127.0.0.1', port: options.port ?? 0, dataDir, claude });
  onTestFinished(() => server.close());
  return { ...server, key: (await readFile(join(dataDir, 'access-key'), 'utf8')).trim() };
}
