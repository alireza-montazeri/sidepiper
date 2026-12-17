import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectId } from '@sidepiper/protocol';
import { readClaudeOutput } from '../claude/claudeOutput';
import { ClaudeProcess } from '../claude/claudeProcess';
import type { ClaudeProgram } from '../claude/claudeProgram';
import { CHAT_TOOLS } from '../claude/conversationArguments';
import { CRASHED, FORGOTTEN, unexpectedTools } from './problems';
import { reasonOf } from './sessionFile';
import { SessionRecord, type SessionRecordOptions } from './sessionRecord';

export interface SessionOptions extends SessionRecordOptions {
  readonly program: ClaudeProgram;
}

/** An idle Claude needs about 100 MB. */
const IDLE_LIMIT_MS = 10 * 60 * 1000;

/** What Claude is working on: from the user's message until the reply ended, one way or another. */
interface Request {
  readonly text: string;
  /** Claude has reported for work. Before that, nothing it says is about this request. */
  isReady: boolean;
  /** Claude was started as if it knew the conversation, and as if it didn't. */
  hasTriedBoth: boolean;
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
  }

  get isWorking(): boolean {
    return this.record.summary.status === 'working';
  }

  send(text: string, model = this.record.summary.model): void {
    clearTimeout(this.#idleTimer);
    if (model !== this.record.summary.model) this.#dismiss();
    const request = { text, isReady: false, hasTriedBoth: false };
    this.#request = request;
    this.record.beginRequest(text, model);
    if (this.#claude) this.#claude.send(text);
    else void this.#start(request);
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
    this.#request = null;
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

    // Empty, because Claude treats the folder it starts in as the user's work.
    const cwd = join(this.#folder, 'scratch');
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const { id, model } = this.record.summary;
    const claude = new ClaudeProcess(this.#program, { id, model, isKnown: this.record.isKnownToClaude }, cwd, (line) => {
      // One that was ended can still have something to say.
      if (claude === this.#claude) this.#onLine(line);
    });
    this.#claude = claude;
    this.#latest = claude;
    void claude.gone.then((lastWords) => {
      if (claude === this.#claude) this.#onGone(lastWords);
    });
    claude.send(request.text);
  }

  /** It ended without being asked to. With nothing to do that doesn't matter: the next message starts another one. */
  #onGone(lastWords: string): void {
    this.#claude = null;
    const request = this.#request;
    if (!request) return;
    if (request.hasTriedBoth || !WRONG_START.test(lastWords)) {
      this.#fail(CRASHED);
      return;
    }
    request.hasTriedBoth = true;
    if (this.record.isKnownToClaude) this.record.addNote(FORGOTTEN);
    this.record.isKnownToClaude = !this.record.isKnownToClaude;
    void this.#start(request);
  }

  /** The conversation is on disk, so the next message can start a new one that knows it all. */
  #dismiss(): void {
    this.#claude?.finish();
    this.#claude = null;
  }

  #end(how: 'completed' | 'failed'): void {
    this.#request = null;
    this.record.endRequest(how);
    if (!this.#claude) return;
    this.#idleTimer = setTimeout(() => {
      this.#dismiss();
    }, IDLE_LIMIT_MS).unref();
  }

  #fail(problem: string): void {
    this.#claude?.kill();
    this.#claude = null;
    this.record.addError(problem);
    this.#end('failed');
  }

  #onLine(line: string): void {
    const request = this.#request;
    if (!request) return;
    const output = readClaudeOutput(line);
    switch (output?.type) {
      case 'ready': {
        request.isReady = true;
        const unexpected = output.tools.filter((tool) => !CHAT_TOOLS.includes(tool));
        if (unexpected.length > 0) this.#fail(unexpectedTools(unexpected));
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
        if (request.isReady) this.#end('completed');
        // It couldn't start, and ends now. What it says then tells why.
        else this.#claude?.finish();
        break;
      case undefined:
    }
  }
}
