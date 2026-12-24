import type { Skill } from '@sidepiper/protocol';
import { haveChanged, type SeenFile } from './installedSkills';

/** With the word "ultra" it starts a review in the cloud that costs extra, and Claude Code has no rule against a word. */
export const ONLY_BY_USER = 'code-review';

/** The longest that Claude reads about one skill. */
const LONGEST_FOR_CLAUDE = 200;

export interface OfferedSkill extends Skill {
  /** What Claude Code calls it. */
  readonly command: string;
  /** Claude Code's other names for it. */
  readonly aliases: readonly string[];
  /** Where it may come from. None for Claude Code's own. */
  readonly files: readonly SeenFile[];
  /** It may let Claude use SidePiper's tools without the check of Auto mode, as its files were then. */
  readonly mayGrantTools: boolean;
}

/** Whether Auto mode can still count on the check once this skill has started. */
export function keepsCheck(skill: OfferedSkill): boolean {
  return !skill.mayGrantTools && !haveChanged(skill.files);
}

/** What one start of Claude in Code has of skills. */
export interface SkillSet {
  readonly offered: readonly OfferedSkill[];
  /** Skills and commands of Claude Code's own that aren't offered. */
  readonly switchedOff: readonly string[];
  /** The folders that Claude Code gets as plugins. */
  readonly plugins: readonly string[];
  /** Where each installed skill really is, with the files that belong to it. */
  readonly folders: readonly string[];
}

/** The one that Claude means, as far as it may choose it. */
export function chosenByClaude({ offered }: SkillSet, name: string): OfferedSkill | undefined {
  return offered.find((skill) => skill.name !== ONLY_BY_USER && (skill.command === name || skill.aliases.includes(name)));
}

/** What Claude reads to choose from. With many skills, less about each, so that all of them fit. */
export function listForClaude({ offered }: SkillSet): string {
  const listed = offered.filter(({ name }) => name !== ONLY_BY_USER);
  const room = Math.min(LONGEST_FOR_CLAUDE, Math.floor(8_000 / Math.max(listed.length, 1)));
  return listed.map(({ command, description }) => `- ${command}: ${cut(description, room)}`).join('\n');
}

export function cut(text: string, most: number): string {
  return text.length > most ? `${text.slice(0, most)}…` : text;
}
