/**
 * Replaces parts of a text and leaves all the rest as it is, down to each line ending. Claude never sees which kind of
 * line ending a file has, so what it sends matches any kind, and a new line gets the kind of the line before it.
 */

/** Text with one kind of line ending, and where the others were. */
interface Plain {
  readonly text: string;
  /** Where the plain text has a line ending that takes two characters in the file, in order. */
  readonly pairs: readonly number[];
}

/** Every place where the old text is, each replaced by the new one. The count is 0 if there is none. */
export function replaceText(file: string, oldText: string, newText: string): { readonly text: string; readonly count: number } {
  const plain = plainOf(file);
  const [old, now] = [plainOf(oldText).text, plainOf(newText).text];
  // What both have at the start and at the end stays as it is in the file.
  const start = countSame(old.length, now.length, (index) => old[index] === now[index]);
  const end = countSame(old.length - start, now.length - start, (index) => old[old.length - 1 - index] === now[now.length - 1 - index]);
  const middle = now.slice(start, now.length - end);

  const pieces: string[] = [];
  let count = 0;
  let done = 0;
  let passed = 0;
  // The first one in the file counts for what comes before it.
  let ending = /\r\n?|\n/.exec(file)?.[0] ?? '\n';
  /** From a place in the plain text to the same one in the file. Only ever asked for places further on. */
  const inFile = (place: number): number => {
    while (passed < plain.pairs.length && (plain.pairs[passed] ?? place) < place) passed += 1;
    return place + passed;
  };
  for (let at = plain.text.indexOf(old); at !== -1; at = plain.text.indexOf(old, at + old.length)) {
    const from = inFile(at + start);
    const kept = file.slice(done, from);
    ending = lastLineEnding(kept) ?? ending;
    pieces.push(kept, middle.replaceAll('\n', ending));
    done = inFile(at + old.length - end);
    count += 1;
  }
  return { text: pieces.join('') + file.slice(done), count };
}

/** The whole text replaced by another, of which the parts that stay the same keep their line endings. */
export function replaceAllText(file: string, newText: string): string {
  return file === '' ? newText : replaceText(file, file, newText).text;
}

function plainOf(text: string): Plain {
  const pairs: number[] = [];
  const plain = text.replace(/\r\n?/g, (ending, at: number) => {
    if (ending === '\r\n') pairs.push(at - pairs.length);
    return '\n';
  });
  return { text: plain, pairs };
}

function countSame(one: number, other: number, isSame: (index: number) => boolean): number {
  const most = Math.min(one, other);
  let count = 0;
  while (count < most && isSame(count)) count += 1;
  return count;
}

function lastLineEnding(text: string): string | undefined {
  const at = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
  return at === -1 ? undefined : text[at] === '\n' && text[at - 1] === '\r' ? '\r\n' : text[at];
}
