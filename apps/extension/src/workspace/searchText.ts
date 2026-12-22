import { stat } from 'node:fs/promises';
import { MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';
import { AnswerLines, names, withNotes } from './answer';
import { CantOpen, Refusal, type ProjectPath } from './projectPath';
import { NotText, readText, TooBig } from './readFile';
import { walk, type Entry } from './walk';

/** Files read at the same time. */
const BATCH_SIZE = 16;

/** A search stops after this long, with what it found, so that Claude isn't left waiting. */
const TIME_LIMIT_MS = 10_000;

/** Room for the notes after the matches. */
const NOTE_ROOM = 3000;

/** A longer line, such as one of a minified file, shows only this much text before and after the match. */
const MAX_LINE_LENGTH = 300;
const AROUND = 100;

export interface SearchRequest {
  readonly folder: ProjectPath;
  readonly text: string;
  /** Aborted when the user stops Claude. */
  readonly signal: AbortSignal | undefined;
}

/** Ends a call that the user stopped. Nothing reads its message, as the server has stopped waiting for it. */
export class Stopped extends Refusal {
  constructor() {
    super('The user stopped this before it was done.');
  }
}

/** What wasn't searched, and why. */
interface Skipped {
  readonly madeByTools: string[];
  readonly offLimits: string[];
  readonly tooBig: string[];
  readonly unopened: string[];
}

/** Each line that has the text, as "file:line: text", as many as fit in one answer, then notes on what wasn't searched. */
export async function searchText({ folder, text, signal }: SearchRequest): Promise<string> {
  const startedAt = Date.now();
  const pattern = new RegExp(text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), 'iu');
  const found = new AnswerLines(MAX_TOOL_RESULT_LENGTH - NOTE_ROOM);
  const skipped: Skipped = { madeByTools: [], offLimits: [], tooBig: [], unopened: [] };
  // An object, because the check below sets it from inside a function.
  const time = { isLate: false };
  // Also asked for every file and folder on the way, because a tree of many folders with few files takes long too.
  const isOver = () => {
    if (signal?.aborted === true) throw new Stopped();
    time.isLate = Date.now() - startedAt >= TIME_LIMIT_MS;
    return time.isLate;
  };
  const files = (await stat(folder.absolute)).isDirectory() ? filesIn(folder, skipped, isOver) : oneFile(folder);
  for await (const batch of files) {
    // Checked before a batch, so that a search that ran out of time always has files left.
    if (isOver()) break;
    const results = await Promise.all(batch.map((file) => searchFile(file, pattern)));
    for (const [index, result] of results.entries()) {
      if (typeof result === 'string') skipped[result].push(batch[index]?.relative ?? '');
      else for (const line of result) found.add(line);
    }
    if (found.isFull) break;
  }
  const notes: string[] = [];
  if (time.isLate) notes.push('(The search stopped after 10 seconds, before every file was searched. To search the rest, search in a smaller folder.)');
  if (found.isFull) notes.push('(More matches were left out because the answer is full. To see them, search in a smaller folder or for longer text.)');
  if (skipped.madeByTools.length > 0) {
    notes.push(`(Not searched because tools made them: ${names(skipped.madeByTools)}. To search one, use search_text with its path.)`);
  }
  if (skipped.offLimits.length > 0) notes.push(`(Not searched because they usually hold passwords or keys, or Git's own records: ${names(skipped.offLimits)}.)`);
  if (skipped.tooBig.length > 0) notes.push(`(Not searched because they are larger than 5 MB: ${names(skipped.tooBig)}.)`);
  if (skipped.unopened.length > 0) notes.push(`(Not searched because they couldn't be opened: ${names(skipped.unopened)}.)`);
  return withNotes(found.lines.length === 0 ? `No matches for "${text}".` : found.lines.join('\n'), notes);
}

/** The files in a folder, a batch at a time, keeping note of what is left out. Ends early once the search is over. */
async function* filesIn(folder: ProjectPath, skipped: Skipped, isOver: () => boolean): AsyncGenerator<Entry[]> {
  let batch: Entry[] = [];
  for await (const entry of walk(folder)) {
    if (isOver()) return;
    switch (entry.kind) {
      case 'file':
        batch.push(entry);
        if (batch.length === BATCH_SIZE) {
          yield batch;
          batch = [];
        }
        break;
      case 'madeByTools':
        skipped.madeByTools.push(`${entry.relative}/`);
        break;
      case 'offLimits':
        skipped.offLimits.push(entry.relative);
        break;
      case 'offLimitsFolder':
        skipped.offLimits.push(`${entry.relative}/`);
        break;
      case 'unopened':
        skipped.unopened.push(`${entry.relative}/`);
        break;
      case 'folder':
      case 'link':
        break;
    }
  }
  if (batch.length > 0) yield batch;
}

/** Claude may also search one file, such as one too long to read in a few parts. */
function oneFile(file: ProjectPath): Iterable<Entry[]> {
  return [[{ ...file, kind: 'file' }]];
}

/** The lines found, or why the file wasn't searched. A file that isn't text is left out without a word. */
async function searchFile(file: Entry, pattern: RegExp): Promise<string[] | 'tooBig' | 'unopened'> {
  let contents: string;
  try {
    contents = (await readText(file)).text;
  } catch (error) {
    if (error instanceof TooBig) return 'tooBig';
    if (error instanceof CantOpen) return 'unopened';
    if (error instanceof NotText) return [];
    throw error;
  }
  const found: string[] = [];
  contents.split(/\r\n|\r|\n/).forEach((line, index) => {
    const shown = around(line.trim(), pattern);
    if (shown !== null) found.push(`${file.relative}:${String(index + 1)}: ${shown}`);
  });
  return found;
}

/** The line if it has the text, cut to the text around the first match if it is long. Null if it doesn't have it. */
function around(line: string, pattern: RegExp): string | null {
  const match = pattern.exec(line);
  if (match === null) return null;
  if (line.length <= MAX_LINE_LENGTH) return line;
  let start = Math.max(0, match.index - AROUND);
  let end = Math.min(line.length, match.index + match[0].length + AROUND);
  // Never split a letter that JavaScript keeps in two halves, such as an emoji.
  if (isLowHalf(line.charCodeAt(start))) start += 1;
  if (isLowHalf(line.charCodeAt(end))) end -= 1;
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

function isLowHalf(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
