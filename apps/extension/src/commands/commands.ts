import { Stopped } from '../workspace/searchText';
import { commandEnvironment } from './environment';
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
  #isClosed = false;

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

  /** The conversation is gone, or the user connected to another server. */
  forget(conversation: string): void {
    for (const key of this.#allowed) if (key.startsWith(`${conversation}\0`)) this.#allowed.delete(key);
  }

  /** Runs a command until it ends, runs out of time, or the signal stops it. Then everything it started has gone. */
  async run({ conversation, command, folder, seconds }: CommandToRun, signal?: AbortSignal): Promise<CommandResult> {
    const output = new Output();
    const tree = await this.#start(conversation, command, folder, (chunk) => {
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
      if (signal?.aborted === true) throw new Stopped();
      output.end();
      return { code: time.isUp ? null : code, timedOut: time.isUp, leftRunning, output: output.read() };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }

  /** Ends everything that runs and forgets every answer, as when the user leaves the server. Settles once all of it is gone. */
  async stopAll(): Promise<void> {
    this.#allowed.clear();
    await Promise.all([...this.#running].map((tree) => tree.stop()));
  }

  /** The same, as VS Code closes. Nothing new starts afterwards. */
  async close(): Promise<void> {
    this.#isClosed = true;
    await this.stopAll();
  }

  async #start(conversation: string, command: string, folder: string, onOutput: (chunk: Buffer) => void): Promise<ProcessTree> {
    if (this.#isClosed) throw new CantStart("VS Code is closing on the user's computer, so nothing ran.");
    const tree = await startTree({ command, folder, environment: commandEnvironment(process.env), onOutput });
    this.#ran.add(conversation);
    this.#running.add(tree);
    void tree.ended.finally(() => this.#running.delete(tree));
    // VS Code may have started to close while it started.
    if (this.#isClosing()) void tree.stop();
    return tree;
  }

  /** Read again after a wait, which TypeScript can't tell from its check before. */
  #isClosing(): boolean {
    return this.#isClosed;
  }
}

function keyOf(conversation: string, kind: CommandKind, command: string): string {
  return `${conversation}\0${kind}\0${command}`;
}
