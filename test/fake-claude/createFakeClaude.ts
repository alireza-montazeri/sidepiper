import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { until } from '../support/clock';
import { crash, isAlive } from './alive';
import type { Asked, Call, Received, Scenario } from './scenario';

export interface FakeClaude {
  /** How to start it. Windows can't start a script as if it were a program, so Node.js is named. */
  readonly program: { readonly command: string; readonly args: readonly string[] };
  imitate(scenario: Scenario): Promise<void>;
  /** Every time it was started so far. */
  calls(): Promise<Call[]>;
  /** The starts of it that still run, oldest first. */
  running(): Promise<Call[]>;
  /** Ends every one that runs, as if the computer lost its power, and waits until they are gone. */
  crash(): Promise<void>;
  /** Everything it would have sent to Anthropic so far. */
  asked(): Promise<Asked[]>;
  /** What each call of a tool gave back to Claude so far, oldest first. */
  received(): Promise<Received[]>;
  /** Waits until this many of its processes hold. */
  holding(count?: number): Promise<void>;
  /** Waits until it holds, then lets every process that does go on. */
  goOn(): Promise<void>;
  /** Claude Code deletes old conversations by itself. */
  forgetEverything(): Promise<void>;
}

/** Everything the fake needs to remember goes into the folder, so each test has its own. */
export async function createFakeClaude(folder: string, scenario: Scenario): Promise<FakeClaude> {
  const files = { calls: join(folder, 'calls.jsonl'), asked: join(folder, 'asked.jsonl'), received: join(folder, 'received.jsonl') };
  const folders = { memory: join(folder, 'memory'), holding: join(folder, 'holding'), running: join(folder, 'running'), alive: join(folder, 'alive') };
  await Promise.all(Object.values(files).map((file) => writeFile(file, '')));
  await Promise.all(Object.values(folders).map((name) => mkdir(name)));
  const imitate = (next: Scenario) => writeFile(join(folder, 'scenario.json'), JSON.stringify(next));
  await imitate(scenario);

  const calls = () => readJsonLines<Call>(files.calls);
  const running = async () => whereAsync(await calls(), ({ mark }) => isAlive(folder, mark));
  /** One file for each process that holds. A process that was ended leaves its file behind. */
  const holding = async () => {
    const names = await readdir(folders.holding);
    return whereAsync(names, async (name) => isAlive(folder, await readFile(join(folders.holding, name), 'utf8').catch(() => '')));
  };
  const waitUntilHolding = async (count = 1) => {
    await until(async () => (await holding()).length >= count);
  };
  return {
    // Not through the global URL, which a test for the panel replaces with that of its pretend browser.
    program: { command: process.execPath, args: [join(dirname(fileURLToPath(import.meta.url)), 'program.ts'), folder] },
    imitate,
    calls,
    running,
    async crash() {
      for (const { mark } of await calls()) await crash(folder, mark);
    },
    asked: () => readJsonLines<Asked>(files.asked),
    received: () => readJsonLines<Received>(files.received),
    holding: waitUntilHolding,
    async goOn() {
      await waitUntilHolding();
      for (const name of await holding()) await rm(join(folders.holding, name));
    },
    async forgetEverything() {
      await rm(folders.memory, { recursive: true });
      await mkdir(folders.memory);
    },
  };
}

async function whereAsync<Item>(items: readonly Item[], test: (item: Item) => Promise<boolean>): Promise<Item[]> {
  const passed = await Promise.all(items.map(test));
  return items.filter((_, index) => passed[index]);
}

async function readJsonLines<Line>(file: string): Promise<Line[]> {
  const lines = (await readFile(file, 'utf8')).split('\n').filter((line) => line !== '');
  return lines.map((line) => JSON.parse(line) as Line);
}
