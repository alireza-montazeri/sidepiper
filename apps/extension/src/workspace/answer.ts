import { MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';

/** Lines of an answer for Claude, as many as fit in the room given. */
export class AnswerLines {
  readonly lines: string[] = [];
  #length = 0;
  #isFull = false;
  readonly #room: number;

  constructor(room: number) {
    this.#room = room;
  }

  /** Whether a line was left out because it didn't fit. */
  get isFull(): boolean {
    return this.#isFull;
  }

  /** Once a line doesn't fit, no more are taken, so that the lines never skip one without a note. */
  add(line: string): void {
    const length = this.#length + line.length + (this.lines.length > 0 ? 1 : 0);
    if (this.#isFull || length > this.#room) {
      this.#isFull = true;
      return;
    }
    this.#length = length;
    this.lines.push(line);
  }
}

/** Notes come after a blank line, each in brackets, so that they can't be taken for part of a file. */
export function withNotes(text: string, notes: readonly string[]): string {
  return notes.length === 0 ? text : `${text}\n\n${notes.join('\n')}`;
}

const CUT = '\n\n(The rest was left out because this answer was too long.)';

/**
 * The server refuses an answer that is too long, and then Claude would get none. The tools keep to the limit by
 * themselves, so this is for whatever they didn't expect, such as a name from the network that never ends.
 */
export function fit(answer: string): string {
  // One less, for the "…".
  return answer.length <= MAX_TOOL_RESULT_LENGTH ? answer : shorten(answer, MAX_TOOL_RESULT_LENGTH - CUT.length - 1) + CUT;
}

/** Names in one note, and the characters they may take together, so that the notes fit in the room kept for them. */
const MAX_NAMES = 10;
const MAX_NAMES_LENGTH = 500;

/** Some of the names, in the same order every time, and how many more there are. At least one shows, cut if it is long. */
export function names(all: readonly string[]): string {
  const [first = '', ...others] = [...all].sort();
  let shown = shorten(first, MAX_NAMES_LENGTH);
  let count = 1;
  for (const name of others) {
    if (count === MAX_NAMES || shown.length + 2 + name.length > MAX_NAMES_LENGTH) break;
    shown += `, ${name}`;
    count += 1;
  }
  return all.length > count ? `${shown} and ${String(all.length - count)} more` : shown;
}

/** Ends with "…" if something was cut. Never splits a letter that JavaScript keeps in two halves, such as an emoji. */
export function shorten(text: string, length: number): string {
  if (text.length <= length) return text;
  const code = text.charCodeAt(length - 1);
  return `${text.slice(0, code >= 0xd800 && code <= 0xdbff ? length - 1 : length)}…`;
}
