import type { FileInProject } from './changes';
import { fileKey } from './projectFiles';

/** What an answer of read_file showed of one version of a file. */
export interface SeenPart {
  /** Of the whole file. */
  readonly hash: string;
  readonly firstLine: number;
  readonly lastLine: number;
  readonly lines: number;
  /** The first line that was too long to show whole. */
  readonly cutLine: number | null;
}

interface Seen {
  readonly hash: string;
  readonly lines: number;
  /** All lines from the first to this one. */
  readonly upTo: number;
  readonly cutLine: number | null;
}

/** What Claude knows of a file as it is now. */
export type Knowledge = 'all' | 'nothing' | 'older' | { readonly upTo: number; readonly lines: number } | { readonly cutLine: number };

/**
 * Which version of each file Claude has seen in each conversation. It may only replace a whole file that it knows, or it
 * would undo what the user wrote since. Kept only while VS Code runs: afterwards Claude has to read a file again.
 */
export class SeenFiles {
  readonly #seen = new Map<string, Seen>();

  read(conversation: string, file: FileInProject, { hash, firstLine, lastLine, lines, cutLine }: SeenPart): void {
    const before = this.#seen.get(keyOf(conversation, file));
    const known = before?.hash === hash ? before : { upTo: 0, cutLine: null };
    this.#seen.set(keyOf(conversation, file), {
      hash,
      lines,
      upTo: firstLine <= known.upTo + 1 ? Math.max(known.upTo, lastLine) : known.upTo,
      cutLine: known.cutLine ?? cutLine,
    });
  }

  /** Claude wrote all of it, or changed one that it knew. */
  knows(conversation: string, file: FileInProject, hash: string): void {
    this.#seen.set(keyOf(conversation, file), { hash, lines: 0, upTo: 0, cutLine: null });
  }

  knowledge(conversation: string, file: FileInProject, hash: string): Knowledge {
    const seen = this.#seen.get(keyOf(conversation, file));
    if (!seen) return 'nothing';
    if (seen.hash !== hash) return 'older';
    if (seen.upTo < seen.lines) return { upTo: seen.upTo, lines: seen.lines };
    return seen.cutLine === null ? 'all' : { cutLine: seen.cutLine };
  }
}

function keyOf(conversation: string, { root, path }: FileInProject): string {
  return JSON.stringify([conversation, fileKey(root), fileKey(path)]);
}
