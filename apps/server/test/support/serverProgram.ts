import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { onTestFinished } from 'vitest';
import { until } from '../../../../test/support/clock';

export interface Ending {
  /** Null if a signal ended it. */
  readonly code: number | null;
  readonly printed: string;
  readonly problems: string;
}

export interface StartedProgram {
  readonly url: string;
  /** Asks it to stop, as systemd does. Windows ends it without asking. */
  stop(): Promise<Ending>;
}

/** The server as the owner starts it: one file, in a process of its own. */
export class ServerProgram {
  readonly #folder: string;
  readonly #file: string;

  private constructor(folder: string, file: string) {
    this.#folder = folder;
    this.#file = file;
  }

  static async build(): Promise<ServerProgram> {
    const folder = await mkdtemp(join(tmpdir(), 'sidepiper-test-'));
    const file = join(folder, 'sidepiper-server.mjs');
    const main = fileURLToPath(new URL('../../src/main.ts', import.meta.url));
    await build({ entryPoints: [main], outfile: file, bundle: true, platform: 'node', format: 'esm', logLevel: 'error' });
    return new ServerProgram(folder, file);
  }

  async remove(): Promise<void> {
    await rm(this.#folder, { recursive: true, force: true, maxRetries: 5 });
  }

  /** Runs it until it ends by itself. */
  run(...args: string[]): Promise<Ending> {
    return this.#spawn(args).ending;
  }

  /** Returns once it listens, on a free port. */
  async start(...args: string[]): Promise<StartedProgram> {
    const { child, ending } = this.#spawn(['--port', '0', ...args]);
    let printed = '';
    child.stdout?.on('data', (piece: Buffer) => {
      printed += piece.toString();
    });
    let hasEnded = false;
    void ending.then(() => {
      hasEnded = true;
    });
    const address = () => /listening on (\S+)/.exec(printed)?.[1];
    await until(() => address() !== undefined || hasEnded);
    const url = address();
    if (url === undefined) throw new Error(`The server didn't start: ${(await ending).problems}`);
    return {
      url,
      stop() {
        child.kill('SIGTERM');
        return ending;
      },
    };
  }

  #spawn(args: string[]): { child: ChildProcess; ending: Promise<Ending> } {
    const child = spawn(process.execPath, [this.#file, ...args], { windowsHide: true, env: { ...process.env, CLAUDE_CONFIG_DIR: join(this.#folder, 'no-claude-settings') } });
    onTestFinished(() => {
      child.kill('SIGKILL');
    });
    const code = new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    const ending = Promise.all([code, text(child.stdout), text(child.stderr)]).then(([ended, printed, problems]) => ({ code: ended, printed, problems }));
    return { child, ending };
  }
}
