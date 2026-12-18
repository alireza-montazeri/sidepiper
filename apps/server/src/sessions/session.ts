import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { HistoryItem, ProjectId } from '@sidepiper/protocol';
import type { ClaudeOutput } from '../claude/claudeOutput';
import { ClaudeProcess, type ClaudeEnding } from '../claude/claudeProcess';
import type { ClaudeProgram } from '../claude/claudeProgram';
import { CHAT_TOOLS } from '../claude/conversationArguments';
import { FORGOTTEN, inPlainWords, LOST_CLAUDE, STOPPED, UNREADABLE, unexpectedTools } from './problems';
import type { Message } from './message';
import { reasonOf } from './sessionFile';
import { SessionRecord, type SessionRecordOptions } from './sessionRecord';

export interface SessionOptions extends SessionRecordOptions {
  readonly program: ClaudeProgram;
}

/** An idle Claude needs about 100 MB. */
const IDLE_LIMIT_MS = 10 * 60 * 1000;

/** Claude normally stops within half a second. */
const STOP_LIMIT_MS = 5_000;

/** What Claude is working on: from the user's message until the reply ended, one way or another. */
interface Request {
  readonly message: Message;
  /** Claude has reported for work. Before that, nothing it says is about this request. */
  isReady: boolean;
  /** Claude was started as if it knew the conversation, and as if it didn't. */
  hasTriedBoth: boolean;
  /** Told once it has ended. The user asked to stop it if somebody is waiting here. */
  readonly waiting: (() => void)[];
}

/** What Claude Code says when it was started the wrong way, in either direction. */
const WRONG_START = /No conversation found with session ID|Session ID \S+ is already in use/;

/** One conversation, and the Claude that takes part in it. */
export class Session {
  readonly project: ProjectId;
  readonly record: SessionRecord;
  readonly #program: ClaudeProgram;
  readonly #folder: string;
  /** The one that takes part. Null if none does, or if it is being ended. */
  #claude: ClaudeProcess | null = null;
  /** The one that was started last. It may still be ending. */
  #latest: ClaudeProcess | null = null;
  #request: Request | null = null;
  #idleTimer: NodeJS.Timeout | undefined;

  constructor(options: SessionOptions) {
    this.project = options.saved.project;
    this.record = new SessionRecord(options);
    this.#program = options.program;
    this.#folder = options.folder;
    // The server stopped in the middle of a reply, and Claude stopped with it.
    if (this.isWorking) this.record.endRequest('failed');
  }

  get isWorking(): boolean {
    return this.record.summary.status === 'working';
  }

  send(message: Message, model = this.record.summary.model): void {
    clearTimeout(this.#idleTimer);
    if (model !== this.record.summary.model) this.#dismiss();
    const request = { message, isReady: false, hasTriedBoth: false, waiting: [] };
    this.#request = request;
    this.record.beginRequest(message.text, model);
    if (this.#claude) this.#claude.send(message, this.record.lostText);
    else void this.#start(request);
  }

  /** Settles once the reply has ended, which may be a moment before it was stopped. */
  async stop(): Promise<void> {
    const request = this.#request;
    if (!request) return;
    const ended = new Promise<void>((resolve) => request.waiting.push(resolve));
    if (request.isReady) this.#claude?.interrupt();
    const tooSlow = setTimeout(() => {
      if (this.#request !== request) return;
      this.#kill();
      this.#endStopped();
    }, STOP_LIMIT_MS);
    await ended;
    clearTimeout(tooSlow);
  }

  async close(): Promise<void> {
    const gone = this.#abandon();
    this.record.close();
    await gone;
  }

  /** Throws if that isn't possible, and then nothing has changed. Otherwise only the files are left, and nobody sees them. */
  delete(): { cleanUp: () => Promise<void> } {
    this.record.delete();
    const gone = this.#abandon();
    return {
      cleanUp: async () => {
        // Windows keeps a folder in which a program runs.
        await gone;
        await this.#removeFolder();
      },
    };
  }

  /** Nothing that Claude is still doing counts any more. Settles when it has ended. */
  async #abandon(): Promise<void> {
    clearTimeout(this.#idleTimer);
    this.#claude = null;
    this.#finishRequest();
    this.#latest?.kill();
    await this.#latest?.gone;
  }

  async #removeFolder(): Promise<void> {
    try {
      await rm(this.#folder, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      console.error(`Couldn't delete all files of a deleted conversation (${reasonOf(error)}). Delete ${this.#folder} by hand.`);
    }
  }

  async #start(request: Request): Promise<void> {
    // Two of them at once would both write to the same conversation.
    await this.#latest?.gone;
    if (this.#request !== request) return;

    const claude = this.#startClaude();
    if (!claude) return;
    this.#claude = claude;
    this.#latest = claude;
    void claude.gone.then((ending) => {
      if (claude === this.#claude) this.#onGone(ending);
    });
    claude.send(request.message, this.record.lostText);
  }

  #startClaude(): ClaudeProcess | undefined {
    // Empty, because Claude treats the folder it starts in as the user's work.
    const cwd = join(this.#folder, 'scratch');
    const { id, model } = this.record.summary;
    try {
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      const claude = new ClaudeProcess(this.#program, { id, model, isKnown: this.record.knownToClaude !== 'no' }, cwd, (output) => {
        // One that was ended can still have something to say.
        if (claude === this.#claude) this.#onOutput(output);
      });
      return claude;
    } catch (error) {
      this.#onLost('notStarted', reasonOf(error));
      return undefined;
    }
  }

  /** It ended without being asked to. With nothing to do that doesn't matter: the next message starts another one. */
  #onGone({ how, reason, lastWords }: ClaudeEnding): void {
    this.#claude = null;
    const request = this.#request;
    if (!request) return;
    if (request.hasTriedBoth || !WRONG_START.test(lastWords)) {
      this.#onLost(how, reason);
      return;
    }
    request.hasTriedBoth = true;
    const known = this.record.knownToClaude;
    // A conversation that Claude only likely had may never have been saved, and then nothing was forgotten.
    if (known === 'surely') this.record.addNote(FORGOTTEN);
    this.record.knownToClaude = known === 'no' ? 'surely' : 'no';
    void this.#start(request);
  }

  /** The conversation is on disk, so the next message can start a new one that knows it all. */
  #dismiss(): void {
    this.#claude?.finish();
    this.#claude = null;
  }

  #finishRequest(): void {
    for (const tell of this.#request?.waiting ?? []) tell();
    this.#request = null;
  }

  #end(how: 'completed' | 'stopped' | 'failed', lastItem?: HistoryItem): void {
    this.record.endRequest(how, lastItem);
    this.#finishRequest();
    if (!this.#claude) return;
    this.#idleTimer = setTimeout(() => {
      this.#dismiss();
    }, IDLE_LIMIT_MS).unref();
  }

  #endStopped(): void {
    this.#end('stopped', { kind: 'note', text: STOPPED });
  }

  #fail(problem: string): void {
    this.#kill();
    this.#end('failed', { kind: 'error', text: problem });
  }

  #onLost(how: ClaudeEnding['how'], reason: string): void {
    // Without its own last words, because they can quote the conversation.
    console.warn(`Claude was lost during a reply in conversation ${this.record.summary.id} (${reason}). Check that "claude" works on this computer.`);
    if (this.#request?.waiting.length) this.#endStopped();
    else this.#fail(LOST_CLAUDE[how]);
  }

  #kill(): void {
    this.#claude?.kill();
    this.#claude = null;
  }

  #onOutput(output: ClaudeOutput): void {
    const request = this.#request;
    if (!request) return;
    switch (output.type) {
      case 'ready': {
        request.isReady = true;
        const unexpected = output.tools.filter((tool) => !CHAT_TOOLS.includes(tool));
        if (unexpected.length > 0) this.#fail(unexpectedTools(unexpected));
        else if (request.waiting.length > 0) this.#claude?.interrupt();
        break;
      }
      case 'begin':
        this.record.beginText();
        break;
      case 'piece':
        this.record.addPiece(output.text);
        break;
      case 'text':
        this.record.addReply(output.text);
        break;
      case 'end':
        if (!request.isReady) {
          // It couldn't start, and ends now. What it says then tells why.
          this.#claude?.finish();
          break;
        }
        if (!output.isError) {
          this.record.knownToClaude = 'surely';
          this.#end('completed');
          break;
        }
        if (this.record.knownToClaude === 'no') this.record.knownToClaude = 'likely';
        if (request.waiting.length > 0) this.#endStopped();
        else this.#end('failed', { kind: 'error', text: inPlainWords(output.text, this.record.summary.model) });
        break;
      case 'unreadable':
        this.#fail(UNREADABLE);
        break;
    }
  }
}
