import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryFolder } from './testServer';

/** What the file of each skill says, by the name of its folder: the lines at its top, then its text. Or all of it at once. */
export type SkillFiles = Readonly<Record<string, { readonly top?: readonly string[]; readonly text?: string } | string>>;

/** A plugin as Claude Code installs one, with these skills. */
export async function pluginFolder(name: string, skills: SkillFiles, manifest: object = {}): Promise<string> {
  const folder = join(await temporaryFolder(), name);
  await mkdir(join(folder, '.claude-plugin'), { recursive: true });
  await writeFile(join(folder, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }));
  await writeSkills(join(folder, 'skills'), skills);
  return folder;
}

/** The owner's own skills are folders in "~/.claude/skills". */
export async function writeSkills(folder: string, skills: SkillFiles): Promise<void> {
  for (const [name, skill] of Object.entries(skills)) {
    await mkdir(join(folder, name), { recursive: true });
    const { top = [], text = `Do what ${name} is for.` } = typeof skill === 'string' ? {} : skill;
    await writeFile(join(folder, name, 'SKILL.md'), typeof skill === 'string' ? skill : ['---', `name: ${name}`, `description: What ${name} is for`, ...top, '---', text, ''].join('\n'));
  }
}
