import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { JOB_SCRIPT } from './windowsJob';

/** How a command ended. */
export interface TreeEnd {
  /** Of the command's own program. Null if it was stopped before it ended by itself. */
  readonly code: number | null;
  /** It left programs running when it ended, and they were stopped with it. */
  readonly leftRunning: boolean;
}

/** One command, and every program it starts, which end together. */
export interface ProcessTree {
  /** Settles once the command's own program has ended, and everything it started is gone. */
  readonly ended: Promise<TreeEnd>;
  /** Ends everything, and settles once all of it is gone. */
  stop(): Promise<void>;
  /** The programs that belong to it at this moment. */
  pids(): Promise<number[]>;
}

export interface TreeOptions {
  /** One line, as the user saw it. */
  readonly command: string;
  readonly folder: string;
  readonly environment: Readonly<Record<string, string>>;
  /** What it prints, and its errors, as they come. */
  readonly onOutput: (chunk: Buffer) => void;
}

/** Nothing of the command ran. The message is for Claude, and says what to do. */
export class CantStart extends Error {}

/**
 * Starts a command so that everything it starts can be ended together: on Windows in a job (D-81), elsewhere in a
 * process group of its own, together with every program that carries its mark in the environment, which also finds
 * those that left the group. Throws CantStart if it couldn't start.
 */
export async function startTree(options: TreeOptions): Promise<ProcessTree> {
  return process.platform === 'win32' ? WindowsTree.start(options) : PosixTree.start(options);
}

/** Longest wait for programs to end after they were told to. On Windows that is at once. */
const GRACE_MS = 1_000;

/** How long to wait for a program that should already have gone, before it is given up on. */
const LAST_WAIT_MS = 5_000;

/** The PowerShell that comes with Windows. Windows writes the names of variables in any case. */
function windowsPowerShell(environment: Readonly<Record<string, string>>): string {
  const systemRoot = Object.entries(environment).find(([name]) => name.toUpperCase() === 'SYSTEMROOT')?.[1] ?? 'C:\\Windows';
  return join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

const ENCODED_SCRIPT = Buffer.from(JOB_SCRIPT, 'utf16le').toString('base64');

const NO_JOB =
  "SidePiper couldn't run this, because Windows didn't let it set up what ends every program a command starts. Nothing ran. Tell the user to run it themselves in a terminal, and that a work computer may block this: whoever looks after it can allow PowerShell to load C# code.";

class WindowsTree implements ProcessTree {
  readonly ended: Promise<TreeEnd>;
  readonly #child: ChildProcess;
  readonly #pidAnswers: ((pids: number[]) => void)[] = [];
  #isStopped = false;
  #closed = false;

  private constructor(child: ChildProcess, lines: AsyncIterable<string>) {
    this.#child = child;
    let end: TreeEnd = { code: null, leftRunning: false };
    const read = (async () => {
      for await (const line of lines) {
        const [word, ...rest] = line.split(' ');
        if (word === 'pids') this.#pidAnswers.shift()?.(rest.map(Number).filter(Number.isInteger));
        else if (word === 'ended') end = { code: Number(rest[0]), leftRunning: rest[1] === 'left' };
      }
    })();
    this.ended = (async () => {
      await Promise.all([read, closeOf(child)]);
      this.#closed = true;
      for (const answer of this.#pidAnswers.splice(0)) answer([]);
      return this.#isStopped ? { code: null, leftRunning: false } : end;
    })();
  }

  static async start({ command, folder, environment, onOutput }: TreeOptions): Promise<WindowsTree> {
    const modules = Object.entries(environment).find(([name]) => name.toUpperCase() === 'PSMODULEPATH')?.[1] ?? '';
    const child = spawn(windowsPowerShell(environment), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED_SCRIPT], {
      // Only the command starts in the project. Where Windows can't name the user's own folder for data, PowerShell
      // keeps a cache in the folder it runs in.
      cwd: tmpdir(),
      env: { ...environment, SIDEPIPER_COMMAND: command, SIDEPIPER_FOLDER: folder, SIDEPIPER_MODULES: modules },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    // Without PowerShell, the control lines end at once, and that is what counts.
    child.on('error', () => undefined);
    child.stdin.on('error', () => undefined);
    child.stdout.on('data', onOutput);
    const lines = controlLines(child);
    const first = await lines.next().catch(() => null);
    if (first?.done !== false || !first.value.startsWith('started')) {
      child.kill();
      throw new CantStart(NO_JOB);
    }
    return new WindowsTree(child, { [Symbol.asyncIterator]: () => lines });
  }

  async stop(): Promise<void> {
    if (this.#closed) return;
    this.#isStopped = true;
    this.#child.stdin?.write('stop\n');
    if (await settlesWithin(this.ended, LAST_WAIT_MS)) return;
    // Without the script, the job ends by itself as the last handle to it closes.
    this.#child.kill();
    await settlesWithin(this.ended, LAST_WAIT_MS);
  }

  async pids(): Promise<number[]> {
    if (this.#closed) return [];
    const answer = new Promise<number[]>((resolve) => this.#pidAnswers.push(resolve));
    this.#child.stdin?.write('pids\n');
    return answer;
  }
}

/** The lines the job script writes for SidePiper, one at a time. Anything else on its error output is left out. */
async function* controlLines(child: ChildProcess): AsyncGenerator<string> {
  let partial = '';
  child.stderr?.setEncoding('utf8');
  for await (const chunk of child.stderr ?? []) {
    // A script that fails writes its own errors here. Only the end of an unfinished line is kept.
    const lines = (partial + String(chunk)).split('\n');
    partial = (lines.pop() ?? '').slice(-1_000);
    for (const line of lines) if (line.startsWith('sidepiper:')) yield line.slice('sidepiper:'.length).trim();
  }
}

class PosixTree implements ProcessTree {
  readonly ended: Promise<TreeEnd>;
  readonly #group: number;
  readonly #mark: string;
  #ending: Promise<void> | null = null;
  #isStopped = false;
  #closed = false;

  private constructor(child: ChildProcess, group: number, mark: string) {
    this.#group = group;
    this.#mark = mark;
    this.ended = (async () => {
      const [code] = (await once(child, 'exit')) as [number | null, NodeJS.Signals | null];
      const leftRunning = !this.#isStopped && (await this.pids()).length > 0;
      await this.#endAll();
      // A program that cleared its environment and left the group could hold the output open for ever.
      await settlesWithin(closeOf(child), LAST_WAIT_MS);
      child.stdout?.destroy();
      child.stderr?.destroy();
      this.#closed = true;
      return { code: this.#isStopped ? null : code, leftRunning };
    })();
  }

  static async start({ command, folder, environment, onOutput }: TreeOptions): Promise<PosixTree> {
    const mark = randomUUID();
    // Errors go where the output goes, in the order they come, as in a terminal. The command is one line.
    const child = spawn('/bin/sh', ['-c', `exec 2>&1\n${command}`], {
      cwd: folder,
      env: { ...environment, SIDEPIPER_RUN: mark },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.on('error', () => undefined);
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    const started = await once(child, 'spawn').then(
      () => true,
      () => false,
    );
    if (!started || child.pid === undefined) throw new CantStart("SidePiper couldn't start /bin/sh on the user's computer, so nothing ran. Tell the user.");
    return new PosixTree(child, child.pid, mark);
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    await this.#endAll();
    await settlesWithin(this.ended, LAST_WAIT_MS);
  }

  async pids(): Promise<number[]> {
    if (this.#closed) return [];
    return process.platform === 'linux' ? linuxMembers(this.#group, this.#mark) : psMembers(this.#group, this.#mark);
  }

  /** First asks each program to end, then forces those that don't. Once is enough, however often it is asked. */
  #endAll(): Promise<void> {
    this.#ending ??= (async () => {
      for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        this.#signal(signal, await this.pids());
        for (let waited = 0; waited < GRACE_MS && (await this.pids()).length > 0; waited += 50) await wait(50);
      }
    })();
    return this.#ending;
  }

  #signal(signal: NodeJS.Signals, pids: readonly number[]): void {
    for (const target of [-this.#group, ...pids]) {
      try {
        process.kill(target, signal);
      } catch {
        // Gone already.
      }
    }
  }
}

/** On Linux, every program in the group or with the mark, from /proc. Programs that have ended but wait for their parent don't count. */
async function linuxMembers(group: number, mark: string): Promise<number[]> {
  const found: number[] = [];
  for (const name of await readdir('/proc').catch(() => [])) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    const stat = await readFile(`/proc/${name}/stat`, 'utf8').catch(() => null);
    if (stat === null) continue;
    // The name of the program, in brackets, can hold spaces and brackets itself.
    const [state, , pgrp] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (state === 'Z') continue;
    if (Number(pgrp) === group || (await hasMark(name, mark))) found.push(pid);
  }
  return found;
}

async function hasMark(pid: string, mark: string): Promise<boolean> {
  const environment = await readFile(`/proc/${pid}/environ`).catch(() => null);
  return environment?.toString('latin1').split('\0').includes(`SIDEPIPER_RUN=${mark}`) === true;
}

/** On macOS, the same from "ps", which shows the environment of the user's own programs. */
async function psMembers(group: number, mark: string): Promise<number[]> {
  const listed = await new Promise<string>((resolve) => {
    execFile('/bin/ps', ['-A', '-E', '-ww', '-o', 'pid=,pgid=,stat=,command='], { maxBuffer: 64 * 1024 * 1024 }, (_error, stdout) => {
      resolve(stdout);
    });
  });
  return listed.split('\n').flatMap((line) => {
    const [pid = '', pgid = '', state = ''] = line.trim().split(/\s+/);
    const isMember = Number(pgid) === group || line.includes(`SIDEPIPER_RUN=${mark}`);
    return isMember && !state.startsWith('Z') && Number(pid) !== process.pid ? [Number(pid)] : [];
  });
}

/** Settles once the program has ended and its output is closed. */
async function closeOf(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    if (child.stdout?.closed !== false && child.stderr?.closed !== false) return;
  }
  await once(child, 'close');
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  const timeout = new AbortController();
  const ended = await Promise.race([promise.then(() => true), wait(ms, false, { signal: timeout.signal }).catch(() => false)]);
  timeout.abort();
  return ended;
}
