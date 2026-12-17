import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectId } from '@sidepiper/protocol';
import { readClaudeOutput } from '../claude/claudeOutput';
import { ClaudeProcess } from '../claude/claudeProcess';
import type { ClaudeProgram } from '../claude/claudeProgram';
import { CHAT_TOOLS } from '../claude/conversationArguments';
import { unexpectedTools } from './problems';
import type { SessionRecord } from './sessionRecord';

export interface SessionOptions {
  readonly project: ProjectId;
  readonly record: SessionRecord;
  readonly program: ClaudeProgram;
  /** Holds everything that belongs to this conversation. */
  readonly folder: string;
}

/** One conversation, and the Claude that takes part in it. */
export class Session {
  readonly project: ProjectId;
  readonly record: SessionRecord;
  readonly #program: ClaudeProgram;
  readonly #folder: string;
  #claude: ClaudeProcess | null = null;

  constructor({ project, record, program, folder }: SessionOptions) {
    this.project = project;
    this.record = record;
    this.#program = program;
    this.#folder = folder;
  }

  send(text: string): void {
    this.record.beginRequest(text);
    this.#claude ??= this.#start();
    this.#claude.send(text);
  }

  /** Leaves no Claude running. */
  async close(): Promise<void> {
    this.#claude?.kill();
    await this.#claude?.gone;
  }

  #start(): ClaudeProcess {
    // Empty, because Claude treats the folder it starts in as the user's work.
    const cwd = join(this.#folder, 'scratch');
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const { id, model } = this.record.summary;
    const claude = new ClaudeProcess(this.#program, { id, model }, cwd, (line) => {
      // One that was ended can still have something to say.
      if (claude === this.#claude) this.#onLine(line);
    });
    return claude;
  }

  #fail(problem: string): void {
    this.#claude?.kill();
    this.#claude = null;
    this.record.addError(problem);
    this.record.endRequest('failed');
  }

  #onLine(line: string): void {
    const output = readClaudeOutput(line);
    switch (output?.type) {
      case 'ready': {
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
        this.record.endRequest('completed');
        break;
      case undefined:
    }
  }
}
