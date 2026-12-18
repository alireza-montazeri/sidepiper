import { MAX_ATTACHMENT_NAME, pictureTypeOf, type Attachment } from '@sidepiper/protocol';
import type { Problem } from '../../src/panel/messages';

/** A file the user attached in one of three ways: the Attach button, pasting or dropping. */
export interface Picked {
  readonly file: File;
  /** Only a drop can bring a folder, and only the drop can tell. */
  readonly isFolder: boolean;
}

export interface Read {
  /** Ready to send, in the order they were picked. */
  readonly files: Attachment[];
  /** One for each file that was refused, saying why and what to do. The others are still attached. */
  readonly problems: Problem[];
}

/** All three ways of attaching lead here, so that every file is checked the same way. */
export async function readFiles(picked: readonly Picked[]): Promise<Read> {
  const files: Attachment[] = [];
  const problems: Problem[] = [];
  for (const one of picked) {
    const read = await readFile(one);
    if ('summary' in read) problems.push(read);
    else files.push(read);
  }
  return { files, problems };
}

async function readFile({ file, isFolder }: Picked): Promise<Attachment | Problem> {
  const name = cleanName(file.name);
  if (isFolder) return refusal(`"${name}" is a folder.`, 'Attach the files in it instead.');
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return refusal(`SidePiper couldn't read "${name}".`, 'Check that the file is still there, then attach it again.');
  }
  const type = pictureTypeOf(bytes);
  if (type) return { kind: 'picture', name, type, data: toBase64(bytes) };
  return { kind: 'text', name, text: new TextDecoder().decode(bytes) };
}

function refusal(summary: string, nextStep: string): Problem {
  return { summary, nextStep, field: null };
}

/**
 * The name goes to Claude next to the file, in quotes. A quote or a line break in it could make what follows look like
 * the file itself, or like words from the system, and invisible characters could hide what it says.
 */
function cleanName(name: string): string {
  const clean = name.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"]/gu, '_').trim() || 'file';
  if (clean.length <= MAX_ATTACHMENT_NAME) return clean;
  // The end tells what kind of file it is, so it stays.
  const ending = /\.[^.]{1,10}$/.exec(clean)?.[0] ?? '';
  return cutAt(clean, MAX_ATTACHMENT_NAME - ending.length - 1) + '…' + ending;
}

/** Never in the middle of a letter that takes two code units. */
function cutAt(text: string, length: number): string {
  const cut = text.slice(0, length);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** In parts, because a whole picture at once would be too many arguments for one call. */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}
