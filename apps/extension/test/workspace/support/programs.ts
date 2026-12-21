import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { until } from '../../../../../test/support/clock';

/** Node.js by its full path, quoted, so that a command finds it on every system without depending on PATH. */
export const NODE = `"${process.execPath}"`;

/** A command that runs this small Node.js program, which is in the project folder. */
export function nodeRuns(file: string, ...args: string[]): string {
  return [NODE, file, ...args].join(' ');
}

/** Writes a Node.js program into the folder. It is CommonJS, so that it needs no package.json. */
export async function addProgram(folder: string, file: string, source: string): Promise<void> {
  await writeFile(join(folder, file), source);
}

/**
 * Programs for tests of what is left running. Each writes a file named "pid-<its pid>" into the folder it runs in when
 * it has started, so that a test can look for each of them afterwards, and then waits for ever unless it says otherwise.
 */
export const PROGRAMS = {
  /** Writes its pid, and waits. */
  'wait.cjs': `require('node:fs').writeFileSync('pid-' + process.pid, ''); setInterval(() => {}, 1000);`,
  /** Starts the next one, three in a row, each waiting. */
  'chain.cjs': `
    const { spawn } = require('node:child_process');
    require('node:fs').writeFileSync('pid-' + process.pid, '');
    const left = Number(process.argv[2] ?? 3) - 1;
    if (left > 0) spawn(process.execPath, [__filename, String(left)], { stdio: 'inherit' });
    setInterval(() => {}, 1000);`,
  /** Starts one that separates itself from it, then ends without waiting, so that its starter is gone. */
  'separate.cjs': `
    const { spawn } = require('node:child_process');
    spawn(process.execPath, ['wait.cjs'], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => process.exit(0), 300);`,
  /** Starts one that separates itself, and waits too. */
  'separateAndWait.cjs': `
    const { spawn } = require('node:child_process');
    require('node:fs').writeFileSync('pid-' + process.pid, '');
    spawn(process.execPath, ['wait.cjs'], { detached: true, stdio: 'ignore' }).unref();
    setInterval(() => {}, 1000);`,
  /** Takes no notice of a request to end, only of force. */
  'stubborn.cjs': `
    process.on('SIGTERM', () => {});
    process.on('SIGINT', () => {});
    process.on('SIGHUP', () => {});
    require('node:fs').writeFileSync('pid-' + process.pid, '');
    setInterval(() => {}, 1000);`,
} as const;

/** Puts every program above into the folder. */
export async function addPrograms(folder: string): Promise<void> {
  for (const [file, source] of Object.entries(PROGRAMS)) await addProgram(folder, file, source);
}

/** The programs that have written their pid into the folder so far. */
export async function startedIn(folder: string): Promise<number[]> {
  return (await readdir(folder)).filter((name) => name.startsWith('pid-')).map((name) => Number(name.slice(4)));
}

/** Waits until this many programs have started in the folder, and returns them. */
export async function untilStarted(folder: string, count: number): Promise<number[]> {
  await until(async () => (await startedIn(folder)).length >= count);
  return startedIn(folder);
}

/**
 * Whether the program still runs, as the system sees it. On Linux a program that has ended but whose parent hasn't
 * noticed yet still has a number, so the state in /proc counts there.
 */
export async function isAlive(pid: number): Promise<boolean> {
  if (process.platform === 'linux') {
    const stat = await readFile(`/proc/${String(pid)}/stat`, 'utf8').catch(() => null);
    return stat !== null && stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  }
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** The programs of this list that still run. */
export async function stillRunning(pids: readonly number[]): Promise<number[]> {
  const alive = await Promise.all(pids.map(async (pid) => ((await isAlive(pid)) ? [pid] : [])));
  return alive.flat();
}
