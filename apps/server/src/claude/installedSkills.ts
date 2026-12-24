import { statSync } from 'node:fs';
import { mkdir, readdir, readFile, readlink, realpath, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import * as z from 'zod';
import { parseJson } from '../parseJson';

/** The owner's own skills aren't part of a plugin. SidePiper puts them into one with this name, because Claude Code takes only those by folder. */
export const PERSONAL = 'personal';

/** Longer than any real one. The rest of such a file isn't looked at. */
const MAX_SKILL_BYTES = 1024 * 1024;

/** A folder that Claude Code gets as a plugin, and what its skills are. */
export interface Plugin {
  readonly name: string;
  readonly folder: string;
  readonly files: readonly SkillFile[];
}

/** A file as it was when the server read it. */
export interface SeenFile {
  readonly path: string;
  readonly changedAt: number;
}

interface SkillFile extends SeenFile {
  /** What Claude Code may call it: after its folder, or after what the file says. */
  readonly names: readonly string[];
  /** False if the file gives its name in a way that this server doesn't read. */
  readonly isNameSure: boolean;
  /** Where the skill really is, with everything that belongs to it. Undefined for a file that stands alone. */
  readonly folder?: string;
  readonly mayGrantTools: boolean;
}

/** The fields that SidePiper needs of what "claude plugin list --json" says. Those that come with Claude Code have no path. */
const PluginListSchema = z.array(z.object({ enabled: z.boolean(), installPath: z.string().optional() }));

const ManifestSchema = z.object({ name: z.string(), skills: z.unknown().optional(), commands: z.unknown().optional() });

export function enabledPlugins(output: string): string[] {
  const listed = PluginListSchema.safeParse(parseJson(output)).data ?? [];
  return listed.flatMap(({ enabled, installPath }) => (enabled && installPath !== undefined && isAbsolute(installPath) ? [installPath] : []));
}

/** Null for a folder that can't be read. Claude Code leaves that one out too. */
export async function readPlugin(folder: string): Promise<Plugin | null> {
  try {
    const manifest = ManifestSchema.safeParse(parseJson(await readFile(join(folder, '.claude-plugin', 'plugin.json'), 'utf8').catch(() => ''))).data;
    const paths = [...(await skillFolders(join(folder, 'skills'))), ...(await commandFiles(join(folder, 'commands')))];
    const files = (await Promise.all(paths.map((path) => readSkillFile(path).catch(() => [])))).flat();
    // Skills in other places aren't looked for, so nothing is known about them.
    const hasOthers = manifest?.skills !== undefined || manifest?.commands !== undefined;
    return { name: manifest?.name ?? basename(folder), folder, files: hasOthers ? files.map((file) => ({ ...file, mayGrantTools: true })) : files };
  } catch {
    return null;
  }
}

/**
 * Whether a skill lets Claude use SidePiper's tools without a check in Auto mode (D-128). Claude Code doesn't say which file
 * a skill comes from, so every one that it could be counts, and a skill without any counts too.
 */
export function mayGrantTools({ files }: Plugin, skill: string): boolean {
  const possible = filesOf(files, skill);
  return possible.length === 0 || possible.some((file) => file.mayGrantTools) || files.some((file) => file.mayGrantTools && !file.isNameSure);
}

/** Those that this skill could come from. */
export function filesOf(files: readonly SkillFile[], skill: string): SkillFile[] {
  return files.filter(({ names }) => names.includes(skill));
}

/** Claude Code may have read them later than this server did. */
export function haveChanged(files: readonly SeenFile[]): boolean {
  return files.some(({ path, changedAt }) => {
    try {
      return statSync(path).mtimeMs !== changedAt;
    } catch {
      return true;
    }
  });
}

/** Makes a plugin that holds nothing but a way to the owner's own skills. Undefined if there are none. */
export async function wrapPersonalSkills(skillsFolder: string, dataDir: string): Promise<string | undefined> {
  if ((await skillFolders(skillsFolder)).length === 0) return undefined;
  const plugin = join(dataDir, 'skills', PERSONAL);
  await mkdir(join(plugin, '.claude-plugin'), { recursive: true, mode: 0o700 });
  await writeFile(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: PERSONAL, version: '1.0.0' }));
  const link = join(plugin, 'skills');
  if ((await readlink(link).catch(() => '')) !== skillsFolder) {
    // Takes away a link, and never a folder with something in it: the owner's skills are behind this one.
    await unlink(link).catch(() => undefined);
    // On Windows, only this kind of link needs no special rights.
    await symlink(skillsFolder, link, 'junction');
  }
  return plugin;
}

/** The file of each skill in this folder. */
async function skillFolders(folder: string): Promise<string[]> {
  const names = await readdir(folder).catch(() => []);
  const files = await Promise.all(names.map(async (name) => {
    const file = join(folder, name, 'SKILL.md');
    return (await stat(file).catch(() => null))?.isFile() === true ? [file] : [];
  }));
  return files.flat();
}

/** The older kind of skill: a file for each, in any folder below this one. */
async function commandFiles(folder: string): Promise<string[]> {
  const names = await readdir(folder, { recursive: true }).catch(() => []);
  return names.filter((name) => name.endsWith('.md')).map((name) => join(folder, name));
}

/** Nothing for what isn't a file, such as a pipe, where reading would never end. */
async function readSkillFile(path: string): Promise<SkillFile[]> {
  // Before the text, so that a change in between isn't missed.
  const found = await stat(path);
  if (!found.isFile()) return [];
  const top = found.size > MAX_SKILL_BYTES ? undefined : topOf(await readFile(path, 'utf8'));
  const isFolder = basename(path) === 'SKILL.md';
  const named = /^name:[ \t]*(["']?)([\p{L}\p{N}._:-]+)\1[ \t]*\r?$/mu.exec(top ?? '')?.[2];
  // A key in quotes can have its letters written as codes.
  const nameKeys = top?.match(/name["']?\s*:|\\[^"\n]*"\s*:/gi)?.length ?? 0;
  return [{
    path,
    changedAt: found.mtimeMs,
    names: [isFolder ? basename(dirname(path)) : basename(path, '.md'), ...(named === undefined ? [] : [named])],
    isNameSure: top !== undefined && nameKeys === (named === undefined ? 0 : 1),
    ...(isFolder && { folder: await realpath(dirname(path)) }),
    // A tool of a tool server can only be named in full. With "\" it could be written in a way that doesn't look like it.
    mayGrantTools: top === undefined || /mcp__|\\/i.test(top),
  }];
}

/**
 * The lines at the top, where a skill says what it may do. Claude Code also takes other ways to mark them, such as "--- "
 * or a "---" in the middle of a line (D-128). All of those end sooner than the usual way, and without that one everything counts.
 */
function topOf(file: string): string {
  const text = file.trimStart();
  if (!text.startsWith('---')) return '';
  return /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)?.[1] ?? text;
}
