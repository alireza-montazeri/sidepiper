import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ClaudeProgram } from './claudeProgram';
import { CONVERSATION_ENVIRONMENT, conversationArguments, type ConversationStart } from './conversationArguments';

const FINISH_LIMIT_MS = 5_000;
const LONGEST_LAST_WORDS = 4_000;

export interface ClaudeEnding {
  readonly how: 'missing' | 'notStarted' | 'ended';
  /** For the owner of the server. Says nothing about the conversation. */
  readonly reason: string;
  /** The end of what it wrote about errors. That can quote the conversation, so it is only for SidePiper to look at. */
  readonly lastWords: string;
}

/** The user may well refer to it, for example with "go on". */
function aboutLostText(lostText: string): string {
  return `Your last reply was cut off, and you no longer know what it said. The user could read this much of it:\n\n${lostText}`;
}

/** One running Claude, holding one conversation. */
export class ClaudeProcess {
  /** Settles once the program has ended, or couldn't be started. */
  readonly gone: Promise<ClaudeEnding>;
  readonly #child: ChildProcessWithoutNullStreams;

  constructor(program: ClaudeProgram, start: ConversationStart, cwd: string, onLine: (line: string) => void) {
    const args = [...program.args, ...conversationArguments(start)];
    this.#child = spawn(program.command, args, { cwd, env: { ...process.env, ...CONVERSATION_ENVIRONMENT }, windowsHide: true });
    this.#readLines(onLine);
    // A program that has ended can't be written to. That it has ended is noticed below.
    this.#child.stdin.on('error', () => undefined);
    let lastWords = '';
    this.#child.stderr.setEncoding('utf8');
    this.#child.stderr.on('data', (text: string) => {
      lastWords = (lastWords + text).slice(-LONGEST_LAST_WORDS);
    });
    this.gone = new Promise((resolve) => {
      this.#child.on('error', (error: NodeJS.ErrnoException) => {
        // Otherwise it is only about a signal that came too late.
        if (this.#child.pid === undefined) resolve({ how: error.code === 'ENOENT' ? 'missing' : 'notStarted', reason: error.message, lastWords });
      });
      this.#child.on('close', (code, signal) => {
        resolve({ how: 'ended', reason: `exit code ${code ?? signal ?? 'unknown'}`, lastWords });
      });
    });
  }

  /**
   * Claude Code runs a message that begins with "/" as a command, such as "/clear", which makes Claude forget everything.
   * The empty line in front turns it into text. It has to be in front of the last part, whatever comes before that.
   */
  send(typed: string, lostText: string): void {
    const content = [{ type: 'text', text: `\n${typed}` }];
    if (lostText !== '') content.unshift({ type: 'text', text: aboutLostText(lostText) });
    this.#write({ type: 'user', message: { role: 'user', content } });
  }

  /**
   * Claude ends the reply as soon as it can, and still knows what it had written. Ending the program would lose that.
   * Only for a Claude that has reported for work. Before that, it can miss this.
   */
  interrupt(): void {
    this.#write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } });
  }

  /** Lets it end by itself, which takes it a few milliseconds when it has nothing to do. */
  finish(): void {
    this.#child.stdin.end();
    const tooSlow = setTimeout(() => {
      this.kill();
    }, FINISH_LIMIT_MS);
    void this.gone.then(() => {
      clearTimeout(tooSlow);
    });
  }

  /** Ends it at once, whatever it is doing. */
  kill(): void {
    this.#child.kill('SIGKILL');
  }

  #write(line: object): void {
    this.#child.stdin.write(`${JSON.stringify(line)}\n`);
  }

  #readLines(onLine: (line: string) => void): void {
    let unfinished = '';
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (text: string) => {
      const [first = '', ...others] = text.split('\n');
      unfinished += first;
      for (const next of others) {
        onLine(unfinished);
        unfinished = next;
      }
    });
  }
}
