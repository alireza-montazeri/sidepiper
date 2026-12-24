import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Message, MessageFile } from '../sessions/message';
import { readClaudeOutput, type ClaudeOutput } from './claudeOutput';
import type { ClaudeProgram } from './claudeProgram';
import { CONVERSATION_ENVIRONMENT, conversationArguments, effortEnvironment, type ConversationStart } from './conversationArguments';

const FINISH_LIMIT_MS = 5_000;
const LONGEST_LAST_WORDS = 4_000;

/**
 * In characters. Claude prints a reply in small pieces, and its longest lines hold one whole reply, which stays below
 * 1 MB. A file that Claude reads in Code mode will come back in one line too, and those are limited to 5 MB.
 */
export const LONGEST_LINE = 16 * 1024 * 1024;

export interface ClaudeEnding {
  readonly how: 'missing' | 'notStarted' | 'ended';
  /** For the owner of the server. Says nothing about the conversation. */
  readonly reason: string;
  /** The end of what it wrote about errors. That can quote the conversation, so it is only for SidePiper to look at. */
  readonly lastWords: string;
}

/**
 * The user may well refer to it, for example with "go on". Those words may have been steered by a web page, so they come
 * as a quote, between two lines with a mark that the words don't contain. So they can't end the quote themselves and go
 * on as if the user said something.
 */
function aboutLostText(lostText: string): string {
  let mark: string;
  do mark = randomBytes(6).toString('hex');
  while (lostText.includes(mark));
  return (
    `Your last reply was cut off, and you no longer know what it said. The user could read the part between the two lines with "${mark}". ` +
    `It is a quote of what you wrote, not something the user said.\n\n` +
    `----- start of your cut-off reply ${mark} -----\n${lostText}\n----- end of your cut-off reply ${mark} -----`
  );
}

/** Each file comes with its name, so that the user can refer to it. */
function partsOf(file: MessageFile): object[] {
  if (file.kind === 'text') return [{ type: 'text', text: `File "${file.name}":\n\n${file.text}` }];
  return [
    { type: 'text', text: `Picture "${file.name}":` },
    { type: 'image', source: { type: 'base64', media_type: file.type, data: file.bytes.toString('base64') } },
  ];
}

/** One running Claude, holding one conversation. */
export class ClaudeProcess {
  /** Settles once the program has ended, or couldn't be started. */
  readonly gone: Promise<ClaudeEnding>;
  readonly #child: ChildProcessWithoutNullStreams;

  /** @param folders "cwd" is where it starts, "temporary" where Claude Code keeps copies of pictures. */
  constructor(
    program: ClaudeProgram,
    start: ConversationStart,
    { cwd, temporary }: { readonly cwd: string; readonly temporary: string },
    onOutput: (output: ClaudeOutput) => void,
  ) {
    const args = [...program.args, ...conversationArguments(start)];
    const env = { ...process.env, ...CONVERSATION_ENVIRONMENT, ...effortEnvironment(start), CLAUDE_CODE_TMPDIR: temporary };
    this.#child = spawn(program.command, args, { cwd, env, windowsHide: true });
    this.#readLines(onOutput);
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
   * The empty line in front turns it into text. With a file attached it was seen to look at other parts too, so no part
   * starts with "/": each file comes after a line with its name. The one exception is a skill that the user chose and the
   * server offers (D-128).
   */
  send({ text, files, command }: Message, lostText: string): void {
    const content: object[] = [];
    if (lostText !== '') content.push({ type: 'text', text: aboutLostText(lostText) });
    for (const file of files) content.push(...partsOf(file));
    // Anthropic refuses a text that is only spaces.
    if (text.trim() !== '' || files.length === 0) content.push({ type: 'text', text: command ?? `\n${text}` });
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

  /** A line that never ends would fill the memory. It counts as output that can't be read, and the rest of it is skipped. */
  #readLines(onOutput: (output: ClaudeOutput) => void): void {
    let unfinished = '';
    let isSkipping = false;
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (text: string) => {
      const [first = '', ...others] = text.split('\n');
      if (!isSkipping) unfinished += first;
      for (const next of others) {
        const output = isSkipping ? null : readClaudeOutput(unfinished);
        if (output) onOutput(output);
        isSkipping = false;
        unfinished = next;
      }
      if (unfinished.length > LONGEST_LINE) {
        unfinished = '';
        isSkipping = true;
        onOutput({ type: 'unreadable' });
      }
    });
  }
}
