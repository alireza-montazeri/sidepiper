import type { LineCounts } from '../../src/panel/messages';

/** In words, because "+3 -1" says nothing to a screen reader. For a whole file only the number counts. */
export function describeLines(lines: LineCounts, isWholeFile: boolean): string {
  if (lines === 'endings') return 'only the line endings changed';
  if (lines === 'notText') return "isn't text";
  if (lines === 'tooLarge') return 'too large to count its lines';
  const { added, removed } = lines;
  if (isWholeFile) return added + removed === 0 ? 'empty' : counted(added + removed);
  const parts = [added > 0 && `${counted(added)} added`, removed > 0 && `${counted(removed)} removed`];
  return parts.filter((part) => part !== false).join(', ');
}

function counted(lines: number): string {
  return lines === 1 ? '1 line' : `${lines.toLocaleString('en')} lines`;
}
