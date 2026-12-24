import { join } from 'node:path';
import { setImmediate as soon } from 'node:timers';
import { act } from '@testing-library/react';
import { onTestFinished } from 'vitest';
import type { LastConversation } from '../../../src/chat/chatControl';
import type { SavedDrafts } from '../../../src/chat/drafts';
import type { Choice, ShownChange } from '../../../src/changesControl';
import type { SshProgram } from '../../../src/connection/sshTunnel';
import type { Credentials, ServerStore } from '../../../src/connectionControl';
import { SidePiper, type KeptByTab, type Question } from '../../../src/sidePiper';
import { Changes } from '../../../src/workspace/changes';
import { HandledCalls } from '../../../src/workspace/handledCalls';
import type { SavedRequests } from '../../../src/workspace/openRequests';
import type { PanelState } from '../../../src/panel/messages';
import type { ProjectFolder } from '../../../src/workspace/toolCallControl';
import { NO_SSH } from '../../connection/support/connectTo';
import { temporaryFolder } from '../../workspace/support/project';
import { fakeVsCode } from './fakeVsCode';

/** What VS Code keeps for one tab. */
export interface KeptTab {
  conversation: LastConversation | null;
  drafts: SavedDrafts;
}

/** What VS Code keeps for SidePiper between its starts. */
export interface Kept {
  server: Credentials | null;
  chat: KeptTab;
  code: KeptTab;
  /** The conversation is the one made for a first message of the Agents tab that the server hasn't accepted yet. */
  agents: KeptTab;
  openRequests: SavedRequests | null;
  /** The model chosen last, in any folder. */
  lastModel: string | null;
  lastEffort: string | null;
  /** The billing notice put away last. */
  billingSeen: unknown;
  /** The folder for what Claude changed. */
  readonly storage: string;
  /** The record of calls that changed or ran something. */
  readonly handledCalls: string;
}

export interface RunningSidePiper {
  readonly sidePiper: SidePiper;
  readonly kept: Kept;
  /** What a window whose panel isn't drawn would show, oldest first. */
  readonly shown: PanelState[];
  /** Every address the extension asked VS Code to open, oldest first. */
  readonly opened: string[];
  /** Every question VS Code was asked to show, oldest first. */
  readonly asked: Question[];
  /** What the user was helped with, oldest first: VS Code was asked to show its dialog or page for it. */
  readonly helped: ('openFolder' | 'manageTrust' | 'showConnection' | 'openChat' | 'openSettings' | 'askToDisconnect' | 'askModelName' | 'cantSaveSetting')[];
  /** As when the user trusts the folder. */
  changeFolder(folder: ProjectFolder): void;
  /** What the user answers to the next question. */
  answer: 'yes' | 'cancel';
  /** The model's name that the user types when VS Code asks for one. Null to cancel. */
  typedModel: string | null;
  /** Every question with several ways to go ahead, oldest first. */
  readonly choices: Choice[];
  /** Files with changes that VS Code hasn't saved. */
  readonly unsaved: string[];
  /** The setting of the user. SidePiper hears of a change, as it does from VS Code. */
  asksAlways: boolean;
  /** Whether VS Code can save a setting. */
  savesSettings: boolean;
  /** Which one the user takes. Null to cancel. */
  choice: string | null;
  /** Every change that VS Code was asked to show, oldest first. */
  readonly views: ShownChange[];
  /** The number on SidePiper's icon. */
  readonly waiting: number;
  /** Every report put on the clipboard, oldest first. */
  readonly copied: string[];
  /** Stops this one, and starts SidePiper again with what it kept, as after a restart of VS Code. */
  restart(): Promise<RunningSidePiper>;
}

/**
 * Runs the real extension, apart from VS Code itself, and joins it to the panel that a test draws. Messages take turns
 * as they do in VS Code, so nothing arrives at once. The server and its conversation are what the test decides.
 */
export async function openSidePiper(
  server: { readonly url: string; readonly key: string },
  { remembered, rememberedCode, lastModel = null, lastEffort = null, folder, asked = [], shared, isDrawn = true, ssh }: OpenOptions = {},
) {
  const lastUsed = (id: string | undefined) => (id === undefined ? null : { server: server.url, id });
  const kept: Kept = {
    server: { address: server.url, key: server.key },
    chat: { conversation: lastUsed(remembered), drafts: {} },
    code: { conversation: lastUsed(rememberedCode), drafts: {} },
    agents: { conversation: null, drafts: {} },
    openRequests: asked.length === 0 ? null : { server: server.url, conversations: [...asked] },
    lastModel,
    lastEffort,
    billingSeen: null,
    storage: await temporaryFolder(),
    handledCalls: join(await temporaryFolder(), 'handled-calls.json'),
  };
  return start(kept, folder, { shared, isDrawn, ssh });
}

interface OpenOptions {
  /** The conversation used last in Chat, and in Code. */
  readonly remembered?: string;
  readonly rememberedCode?: string;
  readonly lastModel?: string | null;
  readonly lastEffort?: string | null;
  readonly folder?: ProjectFolder;
  /** Code conversations in which the user had asked for something before VS Code started, and Claude wasn't done. */
  readonly asked?: readonly string[];
  /** The saved server that every window of the computer shares, instead of one for this window alone. */
  readonly shared?: SharedServer;
  /** False for a second window, whose panel isn't drawn: what it would show is kept in `shown` instead. */
  readonly isDrawn?: boolean;
  /** Stands in for the ssh program. */
  readonly ssh?: SshProgram;
}

interface WindowOptions {
  readonly shared?: SharedServer | undefined;
  readonly isDrawn: boolean;
  readonly ssh?: SshProgram | undefined;
}

/**
 * VS Code's store for the saved server, as every window of one computer shares it. Each window hears of a change a moment
 * later, its own changes included, as VS Code tells them.
 */
export class SharedServer {
  saved: Credentials | null;
  #lastAddress: string;
  readonly #listeners = new Set<() => void>();

  constructor(saved: Credentials | null = null) {
    this.saved = saved;
    this.#lastAddress = saved?.address ?? '';
  }

  /** What one window gets. */
  store(): ServerStore {
    const lastAddress = () => this.#lastAddress;
    return {
      get lastAddress() {
        return lastAddress();
      },
      load: () => Promise.resolve(this.saved),
      save: (credentials) => {
        this.saved = credentials;
        this.#lastAddress = credentials.address;
        this.#tell();
        return Promise.resolve();
      },
      forgetKey: () => {
        this.saved = null;
        this.#tell();
        return Promise.resolve();
      },
      onChange: (listener) => {
        this.#listeners.add(listener);
        return { dispose: () => this.#listeners.delete(listener) };
      },
    };
  }

  #tell(): void {
    soon(() => {
      for (const listener of this.#listeners) listener();
    });
  }
}

async function start(kept: Kept, openedWith: ProjectFolder = { status: 'noFolder' }, { shared, isDrawn, ssh }: WindowOptions = { isDrawn: true }): Promise<RunningSidePiper> {
  let folder = openedWith;
  const helped: RunningSidePiper['helped'] = [];
  let isRunning = true;
  const opened: string[] = [];
  const asked: Question[] = [];
  const choices: Choice[] = [];
  const views: ShownChange[] = [];
  const copied: string[] = [];
  let waiting = 0;
  let asksAlways = false;
  const listeners = new Set<() => void>();
  const shown: PanelState[] = [];
  const sidePiper = new SidePiper({
    ssh: ssh ?? NO_SSH,
    project: { id: 'project-one', name: null },
    folder: () => folder,
    hasUnsavedChanges: (file) => running.unsaved.includes(file),
    askBeforeEveryChange: () => asksAlways,
    setAskBeforeEveryChange(asks) {
      soon(() => {
        if (!running.savesSettings) {
          helped.push('cantSaveSetting');
          return;
        }
        asksAlways = asks;
        sidePiper.settingChanged();
      });
    },
    changes: await Changes.open(kept.storage),
    handledCalls: await HandledCalls.open(kept.handledCalls),
    servers: shared?.store() ?? {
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
    kept: { chat: keeping(kept.chat), code: keeping(kept.code), agents: keeping(kept.agents) },
    openRequests: {
      load: () => kept.openRequests,
      save(requests) {
        kept.openRequests = structuredClone(requests);
      },
    },
    lastChoice: {
      model: {
        load: () => kept.lastModel,
        save(model) {
          kept.lastModel = model;
        },
      },
      effort: {
        load: () => kept.lastEffort,
        save(effort) {
          kept.lastEffort = effort;
        },
      },
    },
    billingSeen: {
      load: () => kept.billingSeen,
      save(seen) {
        kept.billingSeen = structuredClone(seen);
      },
    },
    post(message) {
      if (!isDrawn) {
        if (message.type === 'state') shown.push(structuredClone(message.state));
        return;
      }
      soon(() => {
        if (!isRunning) return;
        act(() => {
          window.dispatchEvent(new MessageEvent('message', { data: structuredClone(message) }));
        });
      });
    },
    openLink: (url) => opened.push(url),
    openAddress: (url) => opened.push(url),
    openFolder: () => helped.push('openFolder'),
    manageTrust: () => helped.push('manageTrust'),
    showConnection: () => helped.push('showConnection'),
    openChat: () => helped.push('openChat'),
    openSettings: () => helped.push('openSettings'),
    askToDisconnect: () => helped.push('askToDisconnect'),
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
    askModelName() {
      helped.push('askModelName');
      return new Promise((resolve) => {
        soon(() => {
          resolve(running.typedModel);
        });
      });
    },
    choose(question) {
      choices.push(question);
      return new Promise((resolve) => {
        soon(() => {
          resolve(running.choice);
        });
      });
    },
    showChange: (change) => views.push(change),
    showWaiting: (count) => {
      waiting = count;
    },
    tellWaiting: () => undefined,
    vsCodeVersion: '1.99.0-test',
    copyDetails: (report) => copied.push(report),
  });
  if (isDrawn) {
    fakeVsCode.deliver = (message) => {
      soon(() => {
        if (isRunning) sidePiper.receive(structuredClone(message));
      });
    };
  }
  const stop = () => {
    isRunning = false;
    return sidePiper.close();
  };
  onTestFinished(stop);
  await sidePiper.start();
  const running: RunningSidePiper = {
    sidePiper,
    kept,
    shown,
    opened,
    asked,
    helped,
    changeFolder(changed) {
      folder = changed;
      sidePiper.folderChanged();
    },
    answer: 'yes',
    typedModel: null,
    choices,
    choice: null,
    views,
    copied,
    unsaved: [],
    get asksAlways() {
      return asksAlways;
    },
    set asksAlways(asks) {
      asksAlways = asks;
      sidePiper.settingChanged();
    },
    savesSettings: true,
    get waiting() {
      return waiting;
    },
    async restart() {
      await stop();
      return start(kept, folder, { shared, isDrawn, ssh });
    },
  };
  return running;
}

function keeping(tab: KeptTab): KeptByTab {
  return {
    conversation: {
      load: () => tab.conversation,
      save(last) {
        tab.conversation = last;
      },
    },
    drafts: {
      load: () => structuredClone(tab.drafts),
      save(drafts) {
        tab.drafts = structuredClone(drafts);
      },
    },
  };
}
