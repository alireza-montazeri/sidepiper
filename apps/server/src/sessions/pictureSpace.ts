import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** In the conversation's folder, so that deleting it removes them too. */
export const PICTURES = 'pictures';

/**
 * Claude Code keeps a copy of every picture it is sent in a temporary folder, and doesn't delete it. Moved in here, it
 * goes when the conversation does.
 */
export const CLAUDE_TEMPORARY = 'tmp';

/**
 * What pictures take on the disk, counted for each conversation's folder from what is really there. Someone with the
 * access key could otherwise fill the disk with them. A folder counts whether or not its conversation could be loaded,
 * because its files take room all the same.
 */
export class PictureSpace {
  readonly #bytes = new Map<string, number>();

  /** Counts every conversation's folder in here. */
  constructor(sessionsFolder: string) {
    for (const name of namesIn(sessionsFolder)) this.measure(join(sessionsFolder, name));
  }

  /** All folders together. */
  get bytes(): number {
    let total = 0;
    for (const bytes of this.#bytes.values()) total += bytes;
    return total;
  }

  /**
   * Counts one folder again. `coming` is what is known to be written there soon, such as Claude's copies of the pictures
   * of a message it has just been sent, until the folder is counted again.
   */
  measure(folder: string, coming = 0): void {
    const bytes = [PICTURES, CLAUDE_TEMPORARY].reduce((total, name) => total + sizeOf(join(folder, name)), coming);
    if (bytes === 0) this.#bytes.delete(folder);
    else this.#bytes.set(folder, bytes);
  }
}

/** What all files in the folder and those below it take. A file or folder that can't be looked at counts as nothing. */
function sizeOf(folder: string): number {
  let bytes = 0;
  for (const name of namesIn(folder)) {
    const path = join(folder, name);
    try {
      const entry = lstatSync(path);
      if (entry.isDirectory()) bytes += sizeOf(path);
      else bytes += entry.size;
    } catch {
      // Gone in the meantime, or not ours to look at.
    }
  }
  return bytes;
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
