import type { MissingProgram } from '@sidepiper/protocol';
import { Stopped } from '../workspace/searchText';
import { App } from './app';
import { commandEnvironment } from './environment';
import { missingProgram } from './missingProgram';
import type { Listening } from './listeningPorts';
import { Output, type OutputText } from './output';
import { CantStart, startTree, type ProcessTree } from './processTree';

/** A command that finishes by itself, or an app that keeps running. The user allows each kind on its own. */
export type CommandKind = 'run' | 'start';

/** How a command that ran has ended. */
export interface CommandResult {
  /** Of the command's own program. Null if it was stopped. */
  readonly code: number | null;
  /** It ran out of time, and was stopped. */
  readonly timedOut: boolean;
  /** It left programs running, and they were stopped. */
  readonly leftRunning: boolean;
  readonly output: OutputText;
  /** It failed because this program isn't installed. */
  readonly missingProgram: MissingProgram | null;
}

/** Apps that run at once in a window. Each can hold ports and memory, and a forgotten one keeps running. */
export const MAX_APPS = 5;

/** Apps that have ended stay readable for Claude, but only so many. */
const MAX_ENDED_APPS = 20;

/** How long start_app waits for an address before it answers without one. */
const ADDRESS_WAIT_MS = 20_000;

/** How long check_url waits for a page. */
const PAGE_WAIT_MS = 10_000;

export const TOO_MANY_APPS = `SidePiper already runs ${String(MAX_APPS)} apps in this window, which is the most it allows. Stop one that is no longer needed with stop_app, or ask the user to stop one, then try again.`;

export interface CommandsOptions {
  /** How long start_app waits for an address. */
  readonly addressWaitMs?: number;
  /** How long check_url waits for a page. */
  readonly pageWaitMs?: number;
  /** Told whenever an app starts, changes or ends. */
  readonly onChange?: () => void;
}

export interface CommandToRun {
  readonly conversation: string;
  readonly command: string;
  readonly folder: string;
  readonly seconds: number;
}

/**
 * The commands of one window: those that run, and what the user allowed for a conversation. All of it is kept in memory
 * only, so that a restart of VS Code forgets every answer and nothing is left running (D-83).
 */
export class Commands {
  readonly #allowed = new Set<string>();
  readonly #running = new Set<ProcessTree>();
  /** Conversations in which a command or an app has run. Undo doesn't cover what those did. */
  readonly #ran = new Set<string>();
  /** In the order they started. */
  readonly #apps = new Map<string, App>();
  /** Apps on their way, which count against the limit already. */
  #appsStarting = 0;
  #appsEver = 0;
  readonly #addressWaitMs: number;
  readonly pageWaitMs: number;
  readonly #onChange: () => void;
  #isClosed = false;

  constructor(options: CommandsOptions = {}) {
    this.#addressWaitMs = options.addressWaitMs ?? ADDRESS_WAIT_MS;
    this.pageWaitMs = options.pageWaitMs ?? PAGE_WAIT_MS;
    this.#onChange = options.onChange ?? (() => undefined);
  }

  /** Only for exactly the same text, kind and conversation. */
  isAllowed(conversation: string, kind: CommandKind, command: string): boolean {
    return this.#allowed.has(keyOf(conversation, kind, command));
  }

  allow(conversation: string, kind: CommandKind, command: string): void {
    this.#allowed.add(keyOf(conversation, kind, command));
  }

  hasRun(conversation: string): boolean {
    return this.#ran.has(conversation);
  }

  /** The conversation is gone: its apps end, and what the user allowed in it is forgotten. */
  async endConversation(conversation: string): Promise<void> {
    for (const key of this.#allowed) if (key.startsWith(`${conversation}\0`)) this.#allowed.delete(key);
    await Promise.all(this.apps(conversation).map((app) => app.stop()));
  }

  /** The apps of a conversation, in the order they started. */
  apps(conversation: string): App[] {
    return [...this.#apps.values()].filter((app) => app.conversation === conversation);
  }

  /** In any conversation of this window. For the user, who sees the app's card. */
  app(id: string): App | null {
    return this.#apps.get(id) ?? null;
  }

  /** The card of an app that has ended goes. */
  removeApp(id: string): void {
    const app = this.#apps.get(id);
    if (app && (app.status === 'stopped' || app.status === 'ended')) this.#apps.delete(id);
    this.#onChange();
  }

  /** Only in the conversation that started it. */
  findApp(conversation: string, id: string): App | null {
    const app = this.#apps.get(id);
    return app?.conversation === conversation ? app : null;
  }

  /** The app of this conversation that already runs exactly this command. */
  runningApp(conversation: string, command: string): App | null {
    return this.apps(conversation).find((app) => app.isRunning && app.command === command) ?? null;
  }

  /**
   * Where a program of a running app of this conversation listens on this port now, if one does. Asked again each time,
   * because an app that ended leaves its port to any other program.
   */
  async listenerFor(conversation: string, port: number, onlyIpv4: boolean): Promise<Listening | null> {
    const found: Listening[] = [];
    for (const app of this.apps(conversation)) found.push(...(await app.listening()));
    const usable = found.filter((listening) => listening.port === port && (!onlyIpv4 || listening.host === '127.0.0.1'));
    return usable.find(({ host }) => host === '127.0.0.1') ?? usable[0] ?? null;
  }

  canStartApp(): boolean {
    return [...this.#apps.values()].filter((app) => app.status !== 'stopped' && app.status !== 'ended').length + this.#appsStarting < MAX_APPS;
  }

  /**
   * Starts an app, and settles once it has an address, has ended, or the time for that is up. If the signal stops it
   * meanwhile, the app ends.
   */
  async startApp({ conversation, command, folder }: Omit<CommandToRun, 'seconds'>, signal?: AbortSignal): Promise<App> {
    if (!this.canStartApp()) throw new CantStart(TOO_MANY_APPS);
    this.#appsStarting += 1;
    const output = new Output();
    let tree: ProcessTree;
    try {
      tree = await this.#start(conversation, command, folder, commandEnvironment(process.env), (chunk) => {
        output.add(chunk);
      });
    } finally {
      this.#appsStarting -= 1;
    }
    this.#appsEver += 1;
    const app = new App({ id: `app-${String(this.#appsEver)}`, conversation, command, output, tree, onChange: this.#onChange });
    this.#apps.set(app.id, app);
    void app.ended.then(() => {
      this.#forgetOldApps();
    });
    this.#onChange();
    await app.settle(this.#addressWaitMs, signal);
    if (signal?.aborted === true) {
      await app.stop();
      throw new Stopped();
    }
    return app;
  }

  /**
   * Runs a command until it ends, runs out of time, or the signal stops it. Then everything it started has gone. Stopped,
   * it still returns what it printed, because it may have done part of its work.
   */
  async run({ conversation, command, folder, seconds }: CommandToRun, signal?: AbortSignal): Promise<CommandResult> {
    const output = new Output();
    const environment = commandEnvironment(process.env);
    const tree = await this.#start(conversation, command, folder, environment, (chunk) => {
      output.add(chunk);
    });
    const time = { isUp: false };
    const stop = () => void tree.stop();
    const timer = setTimeout(() => {
      time.isUp = true;
      stop();
    }, seconds * 1000);
    signal?.addEventListener('abort', stop);
    try {
      if (signal?.aborted === true) stop();
      const { code, leftRunning } = await tree.ended;
      output.end();
      const ended = time.isUp || signal?.aborted === true ? null : code;
      return { code: ended, timedOut: time.isUp, leftRunning, output: output.read(), missingProgram: missingProgram(command, ended, environment) };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }

  /** Ends everything that runs and forgets every answer, as when the user leaves the server. Settles once all of it is gone. */
  async stopAll(): Promise<void> {
    this.#allowed.clear();
    await Promise.all([...[...this.#apps.values()].map((app) => app.stop()), ...[...this.#running].map((tree) => tree.stop())]);
  }

  /** The same, as VS Code closes. Nothing new starts afterwards. */
  async close(): Promise<void> {
    this.#isClosed = true;
    await this.stopAll();
  }

  async #start(conversation: string, command: string, folder: string, environment: Record<string, string>, onOutput: (chunk: Buffer) => void): Promise<ProcessTree> {
    if (this.#isClosed) throw new CantStart("VS Code is closing on the user's computer, so nothing ran.");
    const tree = await startTree({ command, folder, environment, onOutput });
    if (!this.#ran.has(conversation)) {
      this.#ran.add(conversation);
      // Undo now says that it doesn't cover what commands did.
      this.#onChange();
    }
    this.#running.add(tree);
    void tree.ended.finally(() => this.#running.delete(tree));
    // VS Code may have started to close while it started.
    if (this.#isClosing()) void tree.stop();
    return tree;
  }

  #forgetOldApps(): void {
    const ended = [...this.#apps.values()].filter((app) => !app.isRunning && app.status !== 'stopping');
    for (const app of ended.slice(0, Math.max(0, ended.length - MAX_ENDED_APPS))) this.#apps.delete(app.id);
  }

  /** Read again after a wait, which TypeScript can't tell from its check before. */
  #isClosing(): boolean {
    return this.#isClosed;
  }
}

function keyOf(conversation: string, kind: CommandKind, command: string): string {
  return `${conversation}\0${kind}\0${command}`;
}
