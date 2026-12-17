import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { Call, Scenario } from './scenario';

export interface FakeClaude {
  /** How to start it. Windows can't start a script as if it were a program, so Node.js is named. */
  readonly program: { readonly command: string; readonly args: readonly string[] };
  imitate(scenario: Scenario): Promise<void>;
  /** Every time it was started so far. */
  calls(): Promise<Call[]>;
}

/** Everything the fake needs to remember goes into the folder, so each test has its own. */
export async function createFakeClaude(folder: string, scenario: Scenario): Promise<FakeClaude> {
  const callsFile = join(folder, 'calls.jsonl');
  await writeFile(callsFile, '');
  const imitate = (next: Scenario) => writeFile(join(folder, 'scenario.json'), JSON.stringify(next));
  await imitate(scenario);
  return {
    program: { command: process.execPath, args: [fileURLToPath(new URL('program.ts', import.meta.url)), folder] },
    imitate,
    async calls() {
      const lines = (await readFile(callsFile, 'utf8')).split('\n').filter((line) => line !== '');
      return lines.map((line) => JSON.parse(line) as Call);
    },
  };
}
