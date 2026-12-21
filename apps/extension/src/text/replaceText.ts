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

/**
 * Every place where the old text is, each replaced by the new one. The count is 0 if there is none. The text is null if
 * it would be longer than "most" characters: it is measured before it is built, because a few short words in many places
 * can add up to more than the memory holds.
 */
export function replaceText(file: string, oldText: string, newText: string, most: number): { readonly text: string | null; readonly count: number } {
  const plain = plainOf(file);
  const [old, now] = [plainOf(oldText).text, plainOf(newText).text];
  // What both have at the start and at the end stays as it is in the file.
  const start = countSame(old.length, now.length, (index) => old[index] === now[index]);
  const end = countSame(old.length - start, now.length - start, (index) => old[old.length - 1 - index] === now[now.length - 1 - index]);
  const middle = now.slice(start, now.length - end);
  const breaks = countOf('\n', middle);
  /** The middle with each kind of line ending, made only once, because there can be millions of places. */
  const made = new Map([['\n', middle]]);
  const middleWith = (ending: string): string => {
    const known = made.get(ending);
    if (known !== undefined) return known;
    const text = middle.split('\n').join(ending);
    made.set(ending, text);
    return text;
  };

  const pieces: string[] = [];
  let length = 0;
  let isTooLong = false;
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
    count += 1;
    // Still counted, so that Claude learns how many there are.
    if (isTooLong) continue;
    const from = inFile(at + start);
    const kept = file.slice(done, from);
    ending = lastLineEnding(kept) ?? ending;
    length += kept.length + middle.length + breaks * (ending.length - 1);
    isTooLong = length > most;
    if (!isTooLong) pieces.push(kept + middleWith(ending));
    done = inFile(at + old.length - end);
  }
  if (isTooLong || length + file.length - done > most) return { text: null, count };
  return { text: pieces.join('') + file.slice(done), count };
}

/** The whole text replaced by another, of which the parts that stay the same keep their line endings. Null as above. */
export function replaceAllText(file: string, newText: string, most: number): string | null {
  if (file === '') return newText.length > most ? null : newText;
  return replaceText(file, file, newText, most).text;
}

function plainOf(text: string): Plain {
  const pairs: number[] = [];
  const plain = text.replace(/\r\n?/g, (ending, at: number) => {
    if (ending === '\r\n') pairs.push(at - pairs.length);
    return '\n';
  });
  return { text: plain, pairs };
}

function countOf(part: string, text: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) count += 1;
  return count;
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
