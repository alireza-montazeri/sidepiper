import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ClaudeProgram } from './claudeProgram';
import { CONVERSATION_ENVIRONMENT, conversationArguments, type ConversationStart } from './conversationArguments';

const FINISH_LIMIT_MS = 5_000;
const LONGEST_LAST_WORDS = 4_000;

/** One running Claude, holding one conversation. */
export class ClaudeProcess {
  /**
   * Settles once the program has ended, with the last thing it wrote about errors. That can quote the conversation or name
   * files on the server, so it is only for SidePiper to look at.
   */
  readonly gone: Promise<string>;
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
      this.#child.on('close', () => {
        resolve(lastWords);
      });
    });
  }

  /**
   * Claude Code runs a message that begins with "/" as a command, such as "/clear", which makes Claude forget everything.
   * The empty line in front turns it into text. It has to be in front of the last part, whatever comes before that.
   */
  send(typed: string): void {
    this.#write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `\n${typed}` }] } });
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
