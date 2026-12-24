import { onTestFinished, vi } from 'vitest';

const realSetTimeout = setTimeout;

/** Far less than any time limit of the program, so that a slow network has several steps to answer in. */
const STEP_MS = 2_000;

/** GitHub's machines are small and shared, and the same step can take many times longer there than on a developer's computer. */
export const isSlowMachine = process.env.CI !== undefined;

/** Stops the program's clock until `vi.advanceTimersByTimeAsync` moves it. The network and other programs keep real time. */
export function controlClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/**
 * Moves the stopped clock on in short steps, with real time after each, until it is this much later or `isOver` says so.
 * In one jump, a time limit of the program runs out before the network has carried anything.
 */
export async function passTime(ms: number, isOver: () => boolean = () => false): Promise<void> {
  for (let left = ms; left > 0 && !isOver(); left -= STEP_MS) {
    await vi.advanceTimersByTimeAsync(Math.min(left, STEP_MS));
    await settle();
  }
}

/** Waits in real time for something that has no event of its own. The time limit of the test ends it. */
export async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await condition())) await new Promise((resolve) => realSetTimeout(resolve, 10));
}

/** Gives anything that was already sent the real time it needs to arrive, so a test can show that nothing was. */
export async function settle(): Promise<void> {
  await new Promise((resolve) => realSetTimeout(resolve, isSlowMachine ? 150 : 25));
}
