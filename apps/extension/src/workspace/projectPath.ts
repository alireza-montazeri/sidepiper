import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { blockedReason } from './blockedFiles';
import { codeOf, isMissing } from './projectFiles';

/** Something Claude asked for that SidePiper won't or can't do, worded for Claude so that it knows what to do instead. */
export class Refusal extends Error {}

/** A file or folder that the system wouldn't open. */
export class CantOpen extends Refusal {}

/** Turns an error of the system into words for Claude. Anything else is a fault in SidePiper and goes on as it is. */
export function cantOpen(path: string, error: unknown): unknown {
  const code = codeOf(error);
  if (code === null) return error;
  const why = code === 'EACCES' || code === 'EPERM' ? "this computer doesn't allow it" : code === 'EBUSY' ? 'another program is using it' : `the system said ${code}`;
  return new CantOpen(`SidePiper couldn't open ${path}: ${why}. If you need it, ask the user to check it.`);
}

/** The same for a change. Nothing is ever half done, so Claude can simply try again. */
export function cantChange(path: string, error: unknown): unknown {
  const code = codeOf(error);
  if (code === null) return error;
  const why =
    code === 'EACCES' || code === 'EPERM' || code === 'EBUSY'
      ? "another program is using it, or this computer doesn't allow it"
      : code === 'ENOSPC'
        ? 'the drive is full'
        : `the system said ${code}`;
  return new Refusal(`SidePiper couldn't change ${path}: ${why}. Nothing was changed. Try it once more. If it fails again, ask the user to check it.`);
}

/** A path inside the project, after following every link. */
export interface ProjectPath {
  /** For the system. */
  readonly absolute: string;
  /** For Claude: relative to the project, with "/" between folders. "." is the project itself. */
  readonly relative: string;
}

const HOW_TO_WRITE = 'Write paths relative to the project folder, such as "src/index.html".';

/** Windows opens a device for these names, also with an ending such as ".txt". */
const DEVICE = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|(com|lpt)[0-9¹²³])(\..*)?$/iu;

/** What Windows makes of a long name for older programs, such as "ENV~1" for ".env". */
const SHORT_NAME = /^[^.~]{1,6}~\d{1,6}(\.[^.]{0,3})?$/u;

/**
 * Turns a path from Claude into one inside the project, or refuses it with what to do instead. The text is judged first,
 * before the system is asked anything: asked about a network path, Windows may contact that computer and sign in to it.
 * Then links are followed, and the real place is judged again.
 */
export async function resolvePath(root: string, given: string, use: Use = 'read'): Promise<ProjectPath> {
  const parts = partsOf(given);
  refuseBlocked(parts.join('/'), use);
  let absolute: string;
  try {
    absolute = await realpath(join(root, ...parts));
  } catch (error) {
    if (isMissing(error)) throw new Refusal(`"${given}" doesn't exist in the project. Use list_files to see what there is.`);
    throw cantOpen(parts.join('/'), error);
  }
  return within(root, absolute, given, use);
}

/** Where a new file goes, and which folders have to be created for it, outermost first. */
export interface NewPath extends ProjectPath {
  readonly newFolders: readonly string[];
}

/** The same for a file that Claude wants to write, which may not be there yet. Then "newFolders" is there as well. */
export async function resolveTarget(root: string, given: string): Promise<ProjectPath | NewPath> {
  const parts = partsOf(given);
  refuseBlocked(parts.join('/'), 'change');
  // From the whole path back to the folder that is there. The project folder itself always is.
  for (let count = parts.length; ; count -= 1) {
    const place = join(root, ...parts.slice(0, count));
    let absolute: string;
    try {
      absolute = await realpath(place);
    } catch (error) {
      if (!isMissing(error) || count === 0) throw cantOpen(parts.join('/'), error);
      const isLink = await lstat(place).then((found) => found.isSymbolicLink(), () => false);
      if (isLink) throw new Refusal(`"${given}" goes through a link to something that doesn't exist. Use another path, or ask the user to check it.`);
      continue;
    }
    const base = within(root, absolute, given, 'change');
    const missing = parts.slice(count);
    if (missing.length === 0) return base;
    if (!(await lstat(absolute)).isDirectory()) throw new Refusal(`${base.relative} is a file, not a folder, so nothing can be created in it. Use another path.`);
    for (const name of missing) refuseUnusable(name, given);
    const start = base.relative === '.' ? [] : [base.relative];
    const paths = missing.map((_, index) => [...start, ...missing.slice(0, index + 1)].join('/'));
    const path = paths.pop() ?? '';
    // The links before it are gone from the path now, so what is left can name another place.
    refuseBlocked(path, 'change');
    return { absolute: join(absolute, ...missing), relative: path, newFolders: paths };
  }
}

function within(root: string, absolute: string, given: string, use: Use): ProjectPath {
  const inside = relative(root, absolute).split(sep).join('/');
  if (inside === '..' || inside.startsWith('../') || isAbsolute(inside)) {
    throw new Refusal(`"${given}" leads out of the project folder through a link. You can only reach files inside the project folder.`);
  }
  refuseBlocked(inside, use);
  return { absolute, relative: inside === '' ? '.' : inside };
}

/** The folders and the name in a path, from its text alone. Both kinds of slash count on every system. */
function partsOf(given: string): string[] {
  const path = given.replaceAll('\\', '/');
  if (path.startsWith('//')) throw new Refusal(`"${given}" is a network or device path. You can only reach files inside the project folder. ${HOW_TO_WRITE}`);
  if (/^[a-z]:/i.test(path) || path.startsWith('/')) throw new Refusal(`"${given}" is a full path, not one inside the project. ${HOW_TO_WRITE}`);
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(plainName(part, given));
    else if (parts.pop() === undefined) throw new Refusal(`"${given}" leads out of the project folder. You can only reach files inside it. ${HOW_TO_WRITE}`);
  }
  return parts;
}

/**
 * Windows reads some names as another file, as a part of one, or as a device: "file::$DATA" is the file itself, ".env."
 * is ".env", and "CON" waits for someone to type. Refused on every system, so that the rules are the same everywhere.
 */
function plainName(part: string, given: string): string {
  const isTrick = part.includes(':') || /[. ]$/.test(part) || DEVICE.test(part) || SHORT_NAME.test(part);
  if (isTrick) throw new Refusal(`"${given}" isn't a plain name of a file or folder. Write each name exactly as list_files shows it.`);
  return part;
}

/**
 * Letters that a new name can't have. Windows refuses some, and others are invisible or turn the text around, so that a
 * name looks like another one when the user is asked about it.
 */
// eslint-disable-next-line no-control-regex -- Control characters are what it looks for.
const UNUSABLE = /[<>"|?*\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff\p{Cs}]/u;

function refuseUnusable(name: string, given: string): void {
  if (UNUSABLE.test(name)) throw new Refusal(`"${given}" has a character that can't be used in the name of a new file or folder. Use letters, numbers, "-", "_" and ".".`);
}

/** What Claude wants a file for, which decides how a refusal is worded. */
type Use = 'read' | 'change';

function refuseBlocked(path: string, use: Use): void {
  switch (blockedReason(path)) {
    case 'secret':
      throw new Refusal(
        use === 'read'
          ? `"${path}" usually holds passwords or keys, so SidePiper doesn't let you read it. If you need something from it, ask the user to tell you that part, without any passwords or keys.`
          : `"${path}" usually holds passwords or keys, so SidePiper doesn't let you change it. Tell the user what to put in it instead.`,
      );
    case 'git':
      throw new Refusal(
        use === 'read'
          ? "The .git folder holds Git's own records, and SidePiper doesn't let you read it. Ask the user if you need something from the project's history."
          : "The .git folder holds Git's own records, and SidePiper doesn't let you change them. Tell the user what to do in Git instead.",
      );
    case null:
      return;
  }
}
