import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished } from 'vitest';

/** What happens when `ssh` is started, and what is on the server it leads to. */
export interface SshScenario {
  /** Where each port of the server really leads. SidePiper's own is 8765. Any other refuses, as when nothing runs. */
  readonly ports: Readonly<Record<string, number>>;
  /** The files of the server, by the name that the command uses. */
  readonly files: Readonly<Record<string, string>>;
  /** It says this and ends, without connecting. */
  readonly complaint?: string;
  /** Printed first, as some people's shells do. */
  readonly greeting?: string;
  /** The first so many starts find their port on this computer taken. */
  readonly takenPorts?: number;
  /** The server's settings for SSH don't allow what SidePiper needs. */
  readonly forbidsForwarding?: boolean;
  /** From this start on, it doesn't get through and says nothing, until the scenario is changed. The first is 1. */
  readonly hangsFrom?: number;
}

export interface SshCall {
  readonly pid: number;
  readonly args: readonly string[];
}

export interface FakeSsh {
  /** How to start it. Windows can't start a script as if it were a program, so Node.js is named. */
  readonly program: { readonly command: string; readonly args: readonly string[] };
  imitate(scenario: SshScenario): Promise<void>;
  /** Every time it was started so far. */
  calls(): Promise<SshCall[]>;
  /** Whether the one started last still runs. */
  isRunning(): Promise<boolean>;
  /** Ends the one started last, as when the network goes. */
  cut(): Promise<void>;
}

/** A server set up as the installer does it, with this key, at this address on this computer. */
export function serverBehind({ url, key }: { readonly url: string; readonly key: string }, port = '8765'): SshScenario {
  return {
    ports: { [port]: Number(new URL(url).port) },
    files: {
      '/opt/sidepiper/settings': `OWNER=alex\nNODE=/usr/bin/node\nCLAUDE=/home/alex/.local/bin/claude\nPORT=${port}\n`,
      '.sidepiper/access-key': `${key}\n`,
    },
  };
}

/** Everything the fake needs to remember goes into a folder of its own, which goes when the test ends. */
export async function createFakeSsh(scenario: SshScenario): Promise<FakeSsh> {
  const folder = await mkdtemp(join(tmpdir(), 'sidepiper-ssh-'));
  const calls = async () => (await readFile(join(folder, 'calls.jsonl'), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as SshCall);
  const last = async () => {
    const call = (await calls()).at(-1);
    if (!call) throw new Error('ssh was never started');
    return call.pid;
  };
  const isRunning = async () => {
    try {
      return process.kill(await last(), 0);
    } catch {
      return false;
    }
  };
  const imitate = (next: SshScenario) => writeFile(join(folder, 'scenario.json'), JSON.stringify(next));
  await writeFile(join(folder, 'calls.jsonl'), '');
  await imitate(scenario);
  onTestFinished(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));
  return {
    // Not through the global URL, which a test for the panel replaces with that of its pretend browser.
    program: { command: process.execPath, args: [join(dirname(fileURLToPath(import.meta.url)), 'program.ts'), folder] },
    imitate,
    calls,
    isRunning,
    async cut() {
      process.kill(await last());
    },
  };
}
