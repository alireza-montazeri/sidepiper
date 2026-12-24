import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import type { ToolOutcome } from '../tools/toolCalls';

/** The tool that reads the files of a skill, which are on the server (D-128). The user's computer has no part in it. */
export const READ_SKILL_FILE = 'read_skill_file';

const MAX_SKILL_FILE_BYTES = 256 * 1024;

export interface SkillFileOutcome extends ToolOutcome {
  /** For the history: the file, from the folder of its skill on. As Claude wrote it if it isn't one. */
  readonly target: string;
}

/**
 * Reads a file if it really is inside the folder of a skill, whatever links lead there. Every refusal of another file is the
 * same, so that nobody learns what else is on the server.
 *
 * @param temporary Where Claude Code puts the files of its own skills, for this conversation only.
 */
export async function readSkillFile(path: string, folders: readonly string[], temporary: string): Promise<SkillFileOutcome> {
  const refuse = (text: string): SkillFileOutcome => ({ text, isError: true, target: path });
  const notThere = refuse('No skill has this file. Use the full path of a file in the folder that the skill names as its own. For files of the project, use read_file.');
  // Looking for a path such as "\\computer\folder" would already make Windows sign in to that computer.
  if (!isAbsolute(path) || path.includes('\0') || /^[\\/]{2}/.test(path)) return notThere;
  try {
    const file = await realpath(path);
    const target = whereIn(file, [...folders, ...(await ownSkillFolders(file, temporary))]);
    if (target === undefined) return notThere;
    const { size } = await stat(file).then((found) => (found.isFile() ? found : { size: -1 }));
    if (size < 0) return notThere;
    if (size > MAX_SKILL_FILE_BYTES) return refuse(`This file is too large. The limit is ${MAX_SKILL_FILE_BYTES / 1024} KB. Go on without it.`);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file));
    if (text.includes('\0')) return refuse("This file isn't text, so it can't be read. Go on without it.");
    return { text, isError: false, target };
  } catch (error) {
    return error instanceof TypeError ? refuse("This file isn't text, so it can't be read. Go on without it.") : notThere;
  }
}

/** "tidy/notes/how.md" for a file of the skill "tidy". */
function whereIn(file: string, folders: readonly string[]): string | undefined {
  for (const folder of folders) {
    const inside = relative(folder, file);
    if (inside !== '' && !isAbsolute(inside) && inside.split(sep)[0] !== '..') return [basename(folder), ...inside.split(sep)].join('/');
  }
  return undefined;
}

/** "<temporary>/claude/bundled-skills/<version>/<something>/<skill>", with the user's number after "claude" on some systems. */
async function ownSkillFolders(file: string, temporary: string): Promise<string[]> {
  const root = await realpath(temporary).catch(() => undefined);
  if (root === undefined) return [];
  const parts = relative(root, file).split(sep);
  const isOwn = /^claude(-\d+)?$/.test(parts[0] ?? '') && parts[1] === 'bundled-skills' && parts.length > 5;
  return isOwn ? [join(root, ...parts.slice(0, 5))] : [];
}
