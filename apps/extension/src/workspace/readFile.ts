import { open, stat, type FileHandle } from 'node:fs/promises';
import { MAX_FILE_BYTES, MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';
import { decodeText, type DecodedText } from '../text/decodeText';
import { splitLines } from '../text/splitLines';
import { shorten, withNotes } from './answer';
import { hashOf, type FileVersion } from './projectFiles';
import { cantOpen, Refusal, type ProjectPath } from './projectPath';
import type { SeenPart } from './seenFiles';

/** Longer lines are cut, so that one line of a minified file doesn't fill the answer. */
const MAX_LINE_LENGTH = 2000;

/** Room for the note about cut lines, which names at most a few of them. */
const CUT_NOTE_ROOM = 200;

export interface ReadRequest {
  readonly file: ProjectPath;
  readonly startLine: number;
  readonly lineCount: number | undefined;
  /** VS Code holds newer changes than the file has. */
  readonly isUnsaved: boolean;
  /** The user undid what Claude did to it, and Claude doesn't know it yet. */
  readonly isUndone: boolean;
}

interface Part {
  readonly lines: readonly string[];
  /** Numbers of the lines that were cut. */
  readonly cut: readonly number[];
  /** Number of the last line in the part. */
  readonly end: number;
}

/**
 * The file's lines, each after its number and a tab, as many as fit in one answer, then notes. The numbers let Claude ask
 * for the next part, and a note says how, so nothing is left out without Claude knowing.
 */
export async function readFile({ file, startLine, lineCount, isUnsaved, isUndone }: ReadRequest): Promise<{ readonly text: string; readonly seen: SeenPart }> {
  const { text: contents, encoding, bytes } = await readText(file);
  const hash = hashOf(bytes);
  const fileNotes: string[] = [];
  if (isUndone) fileNotes.push(`(The user undid your changes to ${file.relative}. Don't bring back what was undone unless the user asks for it, but do go on with what the user asks for now.)`);
  if (isUnsaved) fileNotes.push("(The user has changes to this file in VS Code that aren't saved yet. This is the saved version.)");
  if (encoding === 'windows-1252') {
    fileNotes.push("(This file isn't saved as UTF-8 or UTF-16, so it was read as Western European text. Some letters of other languages may be wrong.)");
  }
  if (contents === '') return { text: [`(${file.relative} is empty.)`, ...fileNotes].join('\n'), seen: { hash, firstLine: 1, lastLine: 1, lines: 1, cutLine: null } };
  const lines = splitLines(contents);
  const first = startLine - 1;
  if (first >= lines.length) {
    throw new Refusal(`${file.relative} has ${String(lines.length)} lines. Use a start_line from 1 to ${String(lines.length)}.`);
  }
  const last = Math.min(lines.length, lineCount === undefined ? lines.length : first + lineCount);
  const take = (room: number): Part => {
    const taken: string[] = [];
    const cut: number[] = [];
    let length = 0;
    for (let index = first; index < last; index += 1) {
      const text = lines[index] ?? '';
      const shown = shorten(text, MAX_LINE_LENGTH);
      const line = `${String(index + 1)}\t${shown}`;
      length += line.length + (taken.length > 0 ? 1 : 0);
      if (length > room) break;
      taken.push(line);
      if (shown !== text) cut.push(index + 1);
    }
    return { lines: taken, cut, end: first + taken.length };
  };
  const answer = (part: Part) => {
    const { lines: taken, cut, end } = part;
    const notes: string[] = [];
    if (end < lines.length) {
      notes.push(`(Lines ${String(startLine)} to ${String(end)} of ${String(lines.length)} in ${file.relative}. To read on, use start_line ${String(end + 1)}.)`);
    }
    if (cut.length > 0) notes.push(`(${cutNote(cut)} To find text further along a line, use search_text.)`);
    notes.push(...fileNotes);
    return { text: withNotes(taken.join('\n'), notes), seen: { hash, firstLine: startLine, lastLine: end, lines: lines.length, cutLine: cut[0] ?? null } };
  };
  const whole = answer(take(MAX_TOOL_RESULT_LENGTH));
  if (whole.text.length <= MAX_TOOL_RESULT_LENGTH) return whole;
  const partNoteRoom = answer({ lines: [], cut: [], end: lines.length - 1 }).text.length;
  return answer(take(MAX_TOOL_RESULT_LENGTH - partNoteRoom - CUT_NOTE_ROOM));
}

/** A file larger than search_text and read_file take. */
export class TooBig extends Refusal {}

/** A file that isn't text. */
export class NotText extends Refusal {}

/** Refuses what isn't a text file of at most 5 MB. Shared with search_text, so both read a file the same way. */
export async function readText(file: ProjectPath): Promise<DecodedText & FileVersion> {
  const version = await readVersion(file, {
    most: MAX_FILE_BYTES,
    tooBig: `${file.relative} is larger than 5 MB, so SidePiper doesn't read or search it. If you need something from it, ask the user.`,
  });
  const decoded = decodeText(version.bytes);
  if (decoded === null) throw new NotText(`${file.relative} isn't a text file, so SidePiper can't show it to you.`);
  return { ...decoded, ...version };
}

/** What a file holds now, whatever that is. Refuses what is larger than "most", in the words of "tooBig". */
export async function readVersion(file: ProjectPath, { most, tooBig }: { readonly most: number; readonly tooBig: string }): Promise<FileVersion> {
  let version: FileVersion;
  try {
    // Asked before it is opened, because opening something that isn't a file, such as a pipe, can wait for ever.
    const found = await stat(file.absolute);
    if (found.isDirectory()) throw new Refusal(`${file.relative} is a folder. To see what's in it, use list_files.`);
    if (!found.isFile()) throw new Refusal(`${file.relative} isn't an ordinary file, so SidePiper leaves it alone.`);
    const handle = await open(file.absolute, 'r');
    try {
      const { size, mode } = await handle.stat();
      if (size > most) throw new TooBig(tooBig);
      version = { bytes: await readAtMost(handle, most + 1), mode };
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw cantOpen(file.relative, error);
  }
  // The file may have grown since it was measured.
  if (version.bytes.length > most) throw new TooBig(tooBig);
  return version;
}

const PIECE_BYTES = 1024 * 1024;

/** To its end, but never more than this, because another program may make it grow while it is read. */
async function readAtMost(handle: FileHandle, most: number): Promise<Buffer> {
  const pieces: Buffer[] = [];
  let length = 0;
  while (length < most) {
    const piece = Buffer.alloc(Math.min(PIECE_BYTES, most - length));
    const { bytesRead } = await handle.read(piece, 0, piece.length, null);
    if (bytesRead === 0) break;
    pieces.push(piece.subarray(0, bytesRead));
    length += bytesRead;
  }
  return Buffer.concat(pieces, length);
}

function cutNote(cut: readonly number[]): string {
  const after = `${String(MAX_LINE_LENGTH)} characters.`;
  if (cut.length === 1) return `Line ${String(cut[0])} was cut after ${after}`;
  const named = cut.slice(0, 5).map(String);
  const rest = cut.length - named.length;
  const list = rest > 0 ? `${named.join(', ')} and ${String(rest)} more` : `${named.slice(0, -1).join(', ')} and ${named.at(-1) ?? ''}`;
  return `Lines ${list} were cut after ${after}`;
}
