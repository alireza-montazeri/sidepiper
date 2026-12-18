import { beforeEach } from 'vitest';
import type { PanelMessage } from '../../../src/panel/messages';

/** Stands in for the part of VS Code that the panel can reach. Import it before anything from the panel. */
export const fakeVsCode = {
  /** Everything the panel told the extension, oldest first. */
  told: [] as PanelMessage[],
  /** What VS Code keeps for the panel while it is hidden. It ends up in a file. */
  saved: undefined as unknown,
  /** How many times the panel has saved it. */
  saves: 0,
  /** Passes on what the panel says, to an extension that a test runs. */
  deliver: undefined as ((message: PanelMessage) => void) | undefined,
};

beforeEach(() => {
  fakeVsCode.told = [];
  fakeVsCode.saved = undefined;
  fakeVsCode.saves = 0;
  fakeVsCode.deliver = undefined;
});

Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: (message: PanelMessage) => {
      fakeVsCode.told.push(message);
      fakeVsCode.deliver?.(message);
    },
    getState: () => fakeVsCode.saved,
    setState: (state: unknown) => {
      fakeVsCode.saved = state;
      fakeVsCode.saves += 1;
    },
  }),
});
