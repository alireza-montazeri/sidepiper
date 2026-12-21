import { MAX_FILE_BYTES, type DeleteFileSchema, type EditFileSchema, type WriteFileSchema } from '@sidepiper/protocol';
import type * as z from 'zod';
import { decodeText, type DecodedText } from '../text/decodeText';
import { encodeLike, sizeLike } from '../text/encodeText';
import { replaceAllText, replaceText } from '../text/replaceText';
import { mayWrite, type FileVersion } from './projectFiles';
import { Refusal, resolvePath, resolveTarget, type ProjectPath } from './projectPath';
import { readVersion } from './readFile';
import type { Knowledge } from './seenFiles';

/** The original is kept, so that it can be brought back. A larger file is for the user to delete. */
const MAX_DELETE_BYTES = 50 * 1024 * 1024;

/** A change worked out in full. Nothing has been changed yet. */
export interface Plan {
  readonly file: ProjectPath;
  /** Folders to create for it, outermost first. */
  readonly newFolders: readonly string[];
  /** What the file holds now. Null if there is none. */
  readonly before: FileVersion | null;
  /** What it will hold. Null to delete it. */
  readonly after: Uint8Array | null;
  /** Whether Claude then knows everything in the file. */
  readonly isKnown: boolean;
  /** Places that an edit replaces. */
  readonly places: number;
}

export interface PlanOptions {
  readonly root: string;
  readonly hasUnsavedChanges: (file: string) => boolean;
  /** Throws a Refusal if the user has undone what Claude did to this file, and Claude doesn't know it yet. */
  readonly refuseIfUndone: (file: ProjectPath) => void;
  /** What Claude knows of this version of the file. */
  readonly knowledge: (file: ProjectPath, version: FileVersion) => Knowledge;
}

/** Refuses to replace a file that Claude doesn't know as it is now. Whatever the user wrote there since would be lost. */
export async function planWrite({ path, content }: z.infer<typeof WriteFileSchema>, options: PlanOptions): Promise<Plan> {
  const file = await resolveTarget(options.root, path);
  options.refuseIfUndone(file);
  if ('newFolders' in file) {
    refuseIfUnsaved(file, options);
    return { file, newFolders: file.newFolders, before: null, after: encodeNew(file, content), isKnown: true, places: 1 };
  }
  const { before, decoded } = await openText(file, options);
  refuseUnknown(file, options.knowledge(file, before));
  const text = replaceAllText(decoded.text, withoutMark(content), MAX_FILE_BYTES);
  if (text === null) throw tooLarge(file, SMALLER);
  const after = encodeAgain(file, before, decoded, text);
  return { file, newFolders: [], before, after, isKnown: true, places: 1 };
}

export async function planEdit(
  { path, old_text: oldText, new_text: newText, replace_all: isEverywhere = false }: z.infer<typeof EditFileSchema>,
  options: PlanOptions,
): Promise<Plan> {
  if (oldText === newText) throw new Refusal('old_text and new_text are the same, so there is nothing to change.');
  const file = await resolvePath(options.root, path, 'change');
  options.refuseIfUndone(file);
  const { before, decoded } = await openText(file, options);
  const { text, count } = replaceText(decoded.text, oldText, newText, MAX_FILE_BYTES);
  if (count === 0) {
    throw new Refusal(`old_text isn't in ${file.relative}, so nothing was changed. Read the file again, and copy the text exactly, without the line numbers.`);
  }
  if (count > 1 && !isEverywhere) {
    throw new Refusal(
      `old_text is in ${file.relative} ${String(count)} times, so nothing was changed. Include more of the text around the place you mean, or set replace_all to change every one.`,
    );
  }
  if (text === null) throw tooLarge(file, count > 1 ? 'Change fewer places at once, or put less text in each.' : SMALLER);
  const after = encodeAgain(file, before, decoded, text);
  return { file, newFolders: [], before, after, isKnown: options.knowledge(file, before) === 'all', places: count };
}

export async function planDelete({ path }: z.infer<typeof DeleteFileSchema>, options: PlanOptions): Promise<Plan> {
  const file = await resolvePath(options.root, path, 'change');
  options.refuseIfUndone(file);
  const before = await openForChange(file, options, {
    most: MAX_DELETE_BYTES,
    tooBig: `${file.relative} is larger than 50 MB, so SidePiper can't keep a copy to bring it back. Ask the user to delete it.`,
  });
  return { file, newFolders: [], before, after: null, isKnown: false, places: 1 };
}

type Writable = DecodedText & { readonly encoding: Exclude<DecodedText['encoding'], 'windows-1252'> };

/** Refuses a file that couldn't be written back exactly, apart from the change. */
async function openText(file: ProjectPath, options: PlanOptions): Promise<{ before: FileVersion; decoded: Writable }> {
  const before = await openForChange(file, options, {
    most: MAX_FILE_BYTES,
    tooBig: `${file.relative} is larger than 5 MB, so SidePiper doesn't change it. Tell the user what to change in it instead.`,
  });
  const decoded = decodeText(before.bytes);
  if (decoded === null) throw new Refusal(`${file.relative} isn't a text file, so you can't change it. Tell the user what to change instead.`);
  if (!isWritable(decoded)) {
    throw new Refusal(`${file.relative} isn't saved as UTF-8, so SidePiper can't change it without damaging some letters. Ask the user to save it as UTF-8 in VS Code first.`);
  }
  const { bytes } = before;
  if (sizeLike(bytes, decoded.encoding, decoded.text) !== bytes.length || !isSame(encodeLike(bytes, decoded.encoding, decoded.text), bytes)) {
    throw new Refusal(`${file.relative} has damaged letters, so SidePiper can't write it back without losing something. Ask the user to save it as UTF-8 in VS Code first.`);
  }
  return { before, decoded };
}

/** Refuses a file that the user is working on, or that may not be changed. */
async function openForChange(
  file: ProjectPath,
  options: PlanOptions,
  limit: { readonly most: number; readonly tooBig: string },
): Promise<FileVersion> {
  const version = await readVersion(file, limit);
  refuseIfUnsaved(file, options);
  if (!(await mayWrite(file.absolute))) throw new Refusal(`${file.relative} is read-only, so nothing was changed. Ask the user whether it should be changed, and to allow it first.`);
  return version;
}

/** Also for a file that is gone, because it may still be open. */
function refuseIfUnsaved({ absolute, relative: path }: ProjectPath, { hasUnsavedChanges }: PlanOptions): void {
  if (hasUnsavedChanges(absolute)) {
    throw new Refusal(`The user has changes to ${path} in VS Code that aren't saved yet, so nothing was changed. Ask the user to save or undo them first.`);
  }
}

function refuseUnknown({ relative: path }: ProjectPath, knowledge: Knowledge): void {
  if (knowledge === 'all') return;
  const notLost = 'so that nothing the user wrote is lost';
  if (knowledge === 'nothing') {
    throw new Refusal(`${path} already exists, and you haven't read it in this conversation. Read all of it first, ${notLost}. For a small change, use edit_file.`);
  }
  if (knowledge === 'older') {
    throw new Refusal(`${path} has changed since you last read or wrote it, so nothing was changed. Read it again first, ${notLost}. For a small change, use edit_file.`);
  }
  if ('cutLine' in knowledge) {
    throw new Refusal(`Line ${String(knowledge.cutLine)} of ${path} was too long to show you whole, so replacing the file would lose its end. Use edit_file for just what has to change.`);
  }
  const { upTo, lines } = knowledge;
  const seen = upTo === 0 ? `the start of ${path}` : `${path} after line ${String(upTo)} of ${String(lines)}`;
  throw new Refusal(`You haven't read ${seen}. Read on from start_line ${String(upTo + 1)} first, ${notLost}. For a small change, use edit_file.`);
}

// Measured before the bytes are made, so that nothing much larger than the largest file is ever made.
function encodeNew(file: ProjectPath, content: string): Uint8Array {
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw tooLarge(file, SMALLER);
  return checked(file, Buffer.from(content, 'utf8'), withoutMark(content));
}

function encodeAgain(file: ProjectPath, { bytes }: FileVersion, { encoding }: Writable, text: string): Uint8Array {
  if (sizeLike(bytes, encoding, text) > MAX_FILE_BYTES) throw tooLarge(file, SMALLER);
  return checked(file, encodeLike(bytes, encoding, text), text);
}

/** Refuses what the next reader, Claude included, wouldn't get back as it was meant. */
function checked({ relative: path }: ProjectPath, bytes: Uint8Array, text: string): Uint8Array {
  if (decodeText(bytes)?.text !== text) throw new Refusal(`The text for ${path} has characters that can't be saved in this file, so nothing was changed. Leave them out.`);
  return bytes;
}

const SMALLER = 'Make it smaller, or spread it over several files.';

function tooLarge({ relative: path }: ProjectPath, advice: string): Refusal {
  return new Refusal(`${path} would be larger than 5 MB, which is the most SidePiper writes, so nothing was changed. ${advice}`);
}

/** An invisible mark that some Windows programs put at the start. The file decides whether it has one, unless it is new. */
function withoutMark(text: string): string {
  return text.replace(/^\uFEFF/, '');
}

function isWritable(decoded: DecodedText): decoded is Writable {
  return decoded.encoding !== 'windows-1252';
}

/** Whether it is still the change that the user was shown. */
export function isSamePlan(one: Plan, other: Plan): boolean {
  return one.file.absolute === other.file.absolute && isSame(one.before?.bytes ?? null, other.before?.bytes ?? null) && isSame(one.after, other.after);
}

export function isSame(one: Uint8Array | null, other: Uint8Array | null): boolean {
  return one === null || other === null ? one === other : Buffer.compare(one, other) === 0;
}
