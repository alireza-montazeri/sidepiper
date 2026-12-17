import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ClaudeProgram } from './claudeProgram';
import { CONVERSATION_ENVIRONMENT, conversationArguments, type ConversationStart } from './conversationArguments';

/** One running Claude, holding one conversation. */
export class ClaudeProcess {
  /** Settles once the program has ended. */
  readonly gone: Promise<void>;
  readonly #child: ChildProcessWithoutNullStreams;

  constructor(program: ClaudeProgram, start: ConversationStart, cwd: string, onLine: (line: string) => void) {
    const args = [...program.args, ...conversationArguments(start)];
    this.#child = spawn(program.command, args, { cwd, env: { ...process.env, ...CONVERSATION_ENVIRONMENT }, windowsHide: true });
    this.#readLines(onLine);
    this.gone = new Promise((resolve) => {
      this.#child.on('close', () => {
        resolve();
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
