import { open } from 'node:fs/promises';
import { MAX_FILE_BYTES, MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';
import { decodeText, type DecodedText } from '../text/decodeText';
import { withNotes } from './answer';
import { cantOpen, Refusal, type ProjectPath } from './projectPath';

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
export async function readFile({ file, startLine, lineCount, isUnsaved }: ReadRequest): Promise<string> {
  const { text: contents, encoding } = await readText(file);
  const fileNotes: string[] = [];
  if (isUnsaved) fileNotes.push("(The user has changes to this file in VS Code that aren't saved yet. This is the saved version.)");
  if (encoding === 'windows-1252') {
    fileNotes.push("(This file isn't saved as UTF-8 or UTF-16, so it was read as Western European text. Some letters of other languages may be wrong.)");
  }
  if (contents === '') return [`(${file.relative} is empty.)`, ...fileNotes].join('\n');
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
      const shown = text.length > MAX_LINE_LENGTH ? `${shorten(text, MAX_LINE_LENGTH)}…` : text;
      const line = `${String(index + 1)}\t${shown}`;
      length += line.length + (taken.length > 0 ? 1 : 0);
      if (length > room) break;
      taken.push(line);
      if (shown !== text) cut.push(index + 1);
    }
    return { lines: taken, cut, end: first + taken.length };
  };
  const answer = ({ lines: taken, cut, end }: Part) => {
    const notes: string[] = [];
    if (end < lines.length) {
      notes.push(`(Lines ${String(startLine)} to ${String(end)} of ${String(lines.length)} in ${file.relative}. To read on, use start_line ${String(end + 1)}.)`);
    }
    if (cut.length > 0) notes.push(`(${cutNote(cut)} To find text further along a line, use search_text.)`);
    notes.push(...fileNotes);
    return withNotes(taken.join('\n'), notes);
  };
  const whole = answer(take(MAX_TOOL_RESULT_LENGTH));
  if (whole.length <= MAX_TOOL_RESULT_LENGTH) return whole;
  const partNoteRoom = answer({ lines: [], cut: [], end: lines.length - 1 }).length;
  return answer(take(MAX_TOOL_RESULT_LENGTH - partNoteRoom - CUT_NOTE_ROOM));
}

/** A file larger than search_text and read_file take. */
export class TooBig extends Refusal {}

/** A file that isn't text. */
export class NotText extends Refusal {}

/** Refuses what isn't a text file of at most 5 MB. Shared with search_text, so both read a file the same way. */
export async function readText(file: ProjectPath): Promise<DecodedText> {
  const tooBig = new TooBig(`${file.relative} is larger than 5 MB, so SidePiper doesn't read or search it. If you need something from it, ask the user.`);
  let bytes: Uint8Array;
  try {
    const handle = await open(file.absolute, 'r');
    try {
      const stats = await handle.stat();
      if (stats.isDirectory()) throw new Refusal(`${file.relative} is a folder. To see what's in it, use list_files.`);
      if (stats.size > MAX_FILE_BYTES) throw tooBig;
      bytes = await handle.readFile();
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw cantOpen(file.relative, error);
  }
  // The file may have grown since it was measured.
  if (bytes.length > MAX_FILE_BYTES) throw tooBig;
  const decoded = decodeText(bytes);
  if (decoded === null) throw new NotText(`${file.relative} isn't a text file, so SidePiper can't show it to you.`);
  return decoded;
}

function cutNote(cut: readonly number[]): string {
  const after = `${String(MAX_LINE_LENGTH)} characters.`;
  if (cut.length === 1) return `Line ${String(cut[0])} was cut after ${after}`;
  const named = cut.slice(0, 5).map(String);
  const rest = cut.length - named.length;
  const list = rest > 0 ? `${named.join(', ')} and ${String(rest)} more` : `${named.slice(0, -1).join(', ')} and ${named.at(-1) ?? ''}`;
  return `Lines ${list} were cut after ${after}`;
}

/** Never splits a letter that JavaScript keeps in two halves, such as an emoji. */
function shorten(text: string, length: number): string {
  const code = text.charCodeAt(length - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? length - 1 : length);
}

/** Any kind of line ending counts. A last line ending doesn't start another line. */
function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}
