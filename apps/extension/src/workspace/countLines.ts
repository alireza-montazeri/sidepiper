import { MAX_FILE_BYTES } from '@sidepiper/protocol';
import { decodeText } from '../text/decodeText';
import { splitLines } from '../text/splitLines';

/** How much a change did, for the list of modified files. */
export type LineCounts = { readonly added: number; readonly removed: number } | 'endings' | 'notText' | 'tooLarge';

/** Past this many lines that differ, comparing exactly takes too long. */
const MOST_DIFFERENCES = 1_000;

/**
 * Counts as a before-and-after view does, so that a line that moved counts twice. A change that no line shows, such as
 * other line endings, says so. Null stands for a file that isn't there.
 */
export function countLines(before: Uint8Array | null, after: Uint8Array | null): LineCounts {
  if (Math.max(before?.length ?? 0, after?.length ?? 0) > MAX_FILE_BYTES) return 'tooLarge';
  const [old, now] = [linesOf(before), linesOf(after)];
  if (old === null || now === null) return 'notText';
  const counts = compare(old, now);
  return before !== null && after !== null && counts.added === 0 && counts.removed === 0 ? 'endings' : counts;
}

function linesOf(bytes: Uint8Array | null): string[] | null {
  if (bytes === null || bytes.length === 0) return [];
  const decoded = decodeText(bytes);
  return decoded && (decoded.text === '' ? [] : splitLines(decoded.text));
}

function compare(old: readonly string[], now: readonly string[]): { added: number; removed: number } {
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start += 1;
  let end = 0;
  while (end < old.length - start && end < now.length - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end += 1;
  const [oldMiddle, newMiddle] = [old.slice(start, old.length - end), now.slice(start, now.length - end)];
  const differences = countDifferences(oldMiddle, newMiddle);
  if (differences === null) return { added: countMissing(newMiddle, oldMiddle), removed: countMissing(oldMiddle, newMiddle) };
  const added = (differences + newMiddle.length - oldMiddle.length) / 2;
  return { added, removed: differences - added };
}

/**
 * The fewest lines to add and remove together that turn one into the other, or null if there are too many. This is the
 * algorithm by Myers: "furthest" holds how far into the old lines each diagonal gets with the differences so far.
 */
function countDifferences(old: readonly string[], now: readonly string[]): number | null {
  const most = Math.min(old.length + now.length, MOST_DIFFERENCES);
  const middle = most + 1;
  const furthest = new Int32Array(2 * most + 3);
  for (let differences = 0; differences <= most; differences += 1) {
    for (let diagonal = -differences; diagonal <= differences; diagonal += 2) {
      const above = furthest[middle + diagonal + 1] ?? 0;
      const left = furthest[middle + diagonal - 1] ?? 0;
      let x = diagonal === -differences || (diagonal !== differences && left < above) ? above : left + 1;
      while (x < old.length && x - diagonal < now.length && old[x] === now[x - diagonal]) x += 1;
      furthest[middle + diagonal] = x;
      if (x >= old.length && x - diagonal >= now.length) return differences;
    }
  }
  return null;
}

/** Lines that the others don't have as often. Close enough where nearly everything changed. */
function countMissing(lines: readonly string[], others: readonly string[]): number {
  const left = new Map<string, number>();
  for (const line of others) left.set(line, (left.get(line) ?? 0) + 1);
  let missing = 0;
  for (const line of lines) {
    const count = left.get(line) ?? 0;
    if (count === 0) missing += 1;
    else left.set(line, count - 1);
  }
  return missing;
}
