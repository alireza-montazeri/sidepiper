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

/** Names in one note, so that the notes always fit. */
const MAX_NAMES = 10;

/** Some of the names, in the same order every time, and how many more there are. */
export function names(all: readonly string[]): string {
  const shown = [...all].sort().slice(0, MAX_NAMES).join(', ');
  return all.length > MAX_NAMES ? `${shown} and ${String(all.length - MAX_NAMES)} more` : shown;
}
