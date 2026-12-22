import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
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
  /** A web server on any free port of 127.0.0.1. */
  'serve.cjs': `
    require('node:fs').writeFileSync('pid-' + process.pid, '');
    require('node:http').createServer((request, response) => response.end('hello')).listen(0, '127.0.0.1');`,
  /** Starts the next one, three in a row, each waiting. */
  'chain.cjs': `
    const { spawn } = require('node:child_process');
    require('node:fs').writeFileSync('pid-' + process.pid, '');
    const left = Number(process.argv[2] ?? 3) - 1;
    if (left > 0) spawn(process.execPath, [__filename, String(left)], { stdio: 'inherit' });
    setInterval(() => {}, 1000);`,
  /** Starts one that separates itself from it, and ends once that one has started, so that its starter is gone. */
  'separate.cjs': `
    const { existsSync } = require('node:fs');
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['wait.cjs'], { detached: true, stdio: 'ignore' });
    child.unref();
    const check = setInterval(() => { if (existsSync('pid-' + child.pid)) { clearInterval(check); } }, 20);`,
  /** Ends once this many programs have started in the folder. */
  'untilStarted.cjs': `
    const { readdirSync } = require('node:fs');
    const check = setInterval(() => {
      if (readdirSync('.').filter((name) => name.startsWith('pid-')).length >= Number(process.argv[2])) clearInterval(check);
    }, 20);`,
  /** Starts one that separates itself, and waits too. */
  'separateAndWait.cjs': `
    const { spawn } = require('node:child_process');
    require('node:fs').writeFileSync('pid-' + process.pid, '');
    spawn(process.execPath, ['wait.cjs'], { detached: true, stdio: 'ignore' }).unref();
    setInterval(() => {}, 1000);`,
  /** Takes no notice of a request to end, only of force. Leaves a file "asked-<its pid>" when it was asked. */
  'stubborn.cjs': `
    const { writeFileSync } = require('node:fs');
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => writeFileSync('asked-' + process.pid, signal));
    writeFileSync('pid-' + process.pid, '');
    setInterval(() => {}, 1000);`,
  /** Ends when it is asked to, and leaves a file "asked-<its pid>", as a program that cleans up after itself would. */
  'polite.cjs': `
    const { writeFileSync } = require('node:fs');
    process.on('SIGTERM', () => { writeFileSync('asked-' + process.pid, 'SIGTERM'); process.exit(0); });
    writeFileSync('pid-' + process.pid, '');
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

/** Sets variables of this process until the test ends, as VS Code would have set them. Undefined removes one. */
export function setForTest(variables: Record<string, string | undefined>): void {
  const before = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(variables)) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  onTestFinished(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  });
}

/** Notes each time it runs. With "wait", it then runs until it is ended, and with "go", until a file "go" is there. */
export const MARK = `
  const { appendFileSync, existsSync } = require('node:fs');
  appendFileSync('ran.txt', 'ran\\n');
  if (process.argv[2] === 'wait') setInterval(() => {}, 1000);
  if (process.argv[2] === 'go') { const look = setInterval(() => { if (existsSync('go')) clearInterval(look); }, 20); }`;

/** How many times the program above has run in the folder. */
export async function timesRun(folder: string): Promise<number> {
  const text = await readFile(join(folder, 'ran.txt'), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).length;
}
