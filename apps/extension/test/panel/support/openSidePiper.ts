import { setImmediate as soon } from 'node:timers';
import { act } from '@testing-library/react';
import { onTestFinished } from 'vitest';
import type { LastConversation } from '../../../src/chat/chatControl';
import type { SavedDrafts } from '../../../src/chat/drafts';
import type { Credentials } from '../../../src/connectionControl';
import { SidePiper, type Question } from '../../../src/sidePiper';
import { fakeVsCode } from './fakeVsCode';

/** What VS Code keeps for SidePiper between its starts. */
export interface Kept {
  server: Credentials | null;
  conversation: LastConversation | null;
  drafts: SavedDrafts;
  /** The model chosen last, in any folder. */
  lastModel: string | null;
}

export interface RunningSidePiper {
  readonly sidePiper: SidePiper;
  readonly kept: Kept;
  /** Every address the extension asked VS Code to open, oldest first. */
  readonly opened: string[];
  /** Every question VS Code was asked to show, oldest first. */
  readonly asked: Question[];
  /** What the user answers to the next question. */
  answer: 'yes' | 'cancel';
  /** Stops this one, and starts SidePiper again with what it kept, as after a restart of VS Code. */
  restart(): Promise<RunningSidePiper>;
}

/**
 * Runs the real extension, apart from VS Code itself, and joins it to the panel that a test draws. Messages take turns
 * as they do in VS Code, so nothing arrives at once. The server and its conversation are what the test decides.
 */
export async function openSidePiper(
  server: { readonly url: string; readonly key: string },
  { remembered, lastModel = null }: { remembered?: string; lastModel?: string | null } = {},
) {
  return start({
    server: { address: server.url, key: server.key },
    conversation: remembered === undefined ? null : { server: server.url, id: remembered },
    drafts: {},
    lastModel,
  });
}

async function start(kept: Kept): Promise<RunningSidePiper> {
  let isRunning = true;
  const opened: string[] = [];
  const asked: Question[] = [];
  const listeners = new Set<() => void>();
  const sidePiper = new SidePiper({
    project: { id: 'project-one', name: null },
    folder: () => ({ status: 'noFolder' }),
    hasUnsavedChanges: () => false,
    servers: {
      lastAddress: kept.server?.address ?? '',
      load: () => Promise.resolve(kept.server),
      save(credentials) {
        kept.server = credentials;
        for (const listener of listeners) listener();
        return Promise.resolve();
      },
      forgetKey() {
        kept.server = null;
        for (const listener of listeners) listener();
        return Promise.resolve();
      },
      onChange(listener) {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    conversations: {
      load: () => kept.conversation,
      save(last) {
        kept.conversation = last;
      },
    },
    drafts: {
      load: () => structuredClone(kept.drafts),
      save(drafts) {
        kept.drafts = structuredClone(drafts);
      },
    },
    lastModel: {
      load: () => kept.lastModel,
      save(model) {
        kept.lastModel = model;
      },
    },
    post(message) {
      soon(() => {
        if (!isRunning) return;
        act(() => {
          window.dispatchEvent(new MessageEvent('message', { data: structuredClone(message) }));
        });
      });
    },
    openLink: (url) => opened.push(url),
    onServerChange: () => undefined,
    confirm(question) {
      asked.push(question);
      // As a dialog does: the answer comes later.
      return new Promise((resolve) => {
        soon(() => {
          resolve(running.answer === 'yes');
        });
      });
    },
  });
  fakeVsCode.deliver = (message) => {
    soon(() => {
      if (isRunning) sidePiper.receive(structuredClone(message));
    });
  };
  const stop = () => {
    isRunning = false;
    sidePiper.close();
  };
  onTestFinished(stop);
  await sidePiper.start();
  const running: RunningSidePiper = {
    sidePiper,
    kept,
    opened,
    asked,
    answer: 'yes',
    async restart() {
      stop();
      return start(kept);
    },
  };
  return running;
}
