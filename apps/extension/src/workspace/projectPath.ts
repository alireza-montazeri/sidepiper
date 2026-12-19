import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { blockedReason } from './blockedFiles';

/** Something Claude asked for that SidePiper won't or can't do, worded for Claude so that it knows what to do instead. */
export class Refusal extends Error {}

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
export async function resolvePath(root: string, given: string): Promise<ProjectPath> {
  const parts = partsOf(given);
  refuseBlocked(parts.join('/'));
  let absolute: string;
  try {
    absolute = await realpath(join(root, ...parts));
  } catch {
    throw new Refusal(`"${given}" doesn't exist in the project. Use list_files to see what there is.`);
  }
  const inside = relative(root, absolute).split(sep).join('/');
  if (inside === '..' || inside.startsWith('../') || isAbsolute(inside)) {
    throw new Refusal(`"${given}" leads out of the project folder through a link. You can only reach files inside the project folder.`);
  }
  refuseBlocked(inside);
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

function refuseBlocked(path: string): void {
  switch (blockedReason(path)) {
    case 'secret':
      throw new Refusal(
        `"${path}" usually holds passwords or keys, so SidePiper doesn't let you read it. If you need something from it, ask the user to tell you that part, without any passwords or keys.`,
      );
    case 'git':
      throw new Refusal("The .git folder holds Git's own records, and SidePiper doesn't let you read it. Ask the user if you need something from the project's history.");
    case null:
      return;
  }
}
