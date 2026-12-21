/** What Claude gets of a command's or an app's output: its end, as many characters as JavaScript counts. */
export const MAX_OUTPUT = 30_000;

/**
 * Colour codes and lines drawn over take room until they are cleaned away, so more than the limit is kept as it comes.
 * Never more, whatever a program prints.
 */
const KEPT = 2 * MAX_OUTPUT;

/** What is left of the output for Claude or the user. */
export interface OutputText {
  readonly text: string;
  /** The beginning was left out, because there was too much. */
  readonly isCut: boolean;
}

/**
 * The end of what a program prints, bounded as it arrives, so that a program that prints without end can't fill the
 * memory of VS Code. It is read as UTF-8, which Windows' own commands write too while SidePiper runs them.
 */
export class Output {
  readonly #decoder = new TextDecoder();
  #text = '';
  #isCut = false;

  add(chunk: Uint8Array): void {
    this.#text += this.#decoder.decode(chunk, { stream: true });
    if (this.#text.length <= KEPT) return;
    this.#text = this.#text.slice(-KEPT);
    this.#isCut = true;
  }

  /** Call once the program has ended, for the last letter it may have left half written. */
  end(): void {
    this.#text += this.#decoder.decode();
  }

  /** As a terminal would show it, without colour codes, and at most `limit` characters from the end. */
  read(limit = MAX_OUTPUT): OutputText {
    let text = readable(this.#text);
    let isCut = this.#isCut;
    if (text.length > limit) {
      text = text.slice(-limit);
      isCut = true;
    }
    if (isCut) {
      // Starts with a whole line, and never with half of a letter that JavaScript keeps in two.
      const lineStart = text.indexOf('\n');
      text = lineStart >= 0 && lineStart < 1_000 ? text.slice(lineStart + 1) : text.replace(/^[\udc00-\udfff]/, '');
    }
    return { text: text.trimEnd(), isCut };
  }
}

/* eslint-disable no-control-regex -- These find exactly the control characters that terminals act on. */
/** Codes that set colours, move the cursor or name the window. */
const TERMINAL_CODES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]?/g;
/** Every control character but the tab and the line break, which are left once the codes have gone. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;
/* eslint-enable no-control-regex */

/** A line that a program drew over, as a progress bar does, shows only how it was drawn last. */
function readable(text: string): string {
  return text
    .replace(TERMINAL_CODES, '')
    .split('\n')
    .map((line) => {
      const drawn = line.replace(/\r+$/, '');
      return drawn.slice(drawn.lastIndexOf('\r') + 1);
    })
    .join('\n')
    .replace(CONTROL, '');
}
