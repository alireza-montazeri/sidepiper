import { onTestFinished, vi } from 'vitest';

const realSetTimeout = setTimeout;

/** GitHub's machines are small and shared, and the same step can take many times longer there than on a developer's computer. */
export const isSlowMachine = process.env.CI !== undefined;

/** Stops the program's clock until `vi.advanceTimersByTimeAsync` moves it. The network and other programs keep real time. */
export function controlClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/** Waits in real time for something that has no event of its own. The time limit of the test ends it. */
export async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await condition())) await new Promise((resolve) => realSetTimeout(resolve, 10));
}

/** Gives anything that was already sent the real time it needs to arrive, so a test can show that nothing was. */
export async function settle(): Promise<void> {
  await new Promise((resolve) => realSetTimeout(resolve, isSlowMachine ? 150 : 25));
}
