import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/** A command of Claude Code. A skill is one that Claude can use too. */
export interface Command {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string;
  readonly aliases?: readonly string[];
  readonly builtin?: true;
  readonly menuDescription?: string;
  /** Only for the fake: what the file of the skill says. Undefined for a plain command. */
  readonly skill?: { readonly allowedTools: string; readonly isForked: boolean };
}

const own = (name: string, menuDescription: string, argumentHint = ''): Command => ({
  name,
  description: `${menuDescription}. ${'Claude Code describes its own skills at length, for Claude. '.repeat(8)}`,
  menuDescription,
  argumentHint,
  builtin: true,
  skill: { allowedTools: '', isForked: name === 'code-review' },
});

const plain = (name: string): Command => ({ name, description: `Does what /${name} does in a terminal`, argumentHint: '', builtin: true });

/** Some of the 45 that Claude Code 2.1.351 listed on 24 December 2026. */
const BUILT_IN: readonly Command[] = [
  ...['compact', 'clear', 'cost', 'config', 'context', 'model'].map(plain),
  own('code-review', 'Review the current diff or a PR for bugs', '[low|medium|high|xhigh|max]'),
  own('update-config', 'Change settings: hooks, permissions, environment variables'),
  own('loop', 'Repeat a prompt or command on an interval', '[interval] [prompt]'),
  own('dataviz', 'Chart and dashboard design guidance'),
  own('verify', 'Try your change and report if it works'),
  own('simplify', 'Clean up the changed code without changing behavior', '[<target>]'),
  own('claude-api', 'Build and debug apps that use the Claude API'),
  own('run', 'Launch this project’s app to see your change working'),
  own('init', 'Initialize a new CLAUDE.md file with codebase documentation'),
];

/** What a start of Claude Code with these arguments has: its own commands, and the skills of each "--plugin-dir". */
export function commandsOf(given: readonly string[]): Command[] {
  const folders = given.flatMap((argument, index) => (given[index - 1] === '--plugin-dir' ? [argument] : []));
  return [...BUILT_IN, ...folders.flatMap(skillsIn)];
}

/** Claude Code skips a folder that isn't there without a word. */
function skillsIn(folder: string): Command[] {
  const manifestFile = join(folder, '.claude-plugin', 'plugin.json');
  const manifest = existsSync(manifestFile) ? (JSON.parse(readFileSync(manifestFile, 'utf8')) as { name: string; skills?: string }) : { name: basename(folder) };
  return ['skills', ...(manifest.skills === undefined ? [] : [manifest.skills])].flatMap((path) => {
    const skills = join(folder, path);
    const names = existsSync(skills) ? readdirSync(skills).filter((name) => existsSync(join(skills, name, 'SKILL.md'))) : [];
    return names.map((name): Command => {
      // Seen on 24 December 2026: spaces after the lines and a "---" at the end of another line work too.
      const front = /^---\s*\n([\s\S]*?)---/.exec(readFileSync(join(skills, name, 'SKILL.md'), 'utf8'))?.[1] ?? '';
      const field = (key: string) => new RegExp(`^${key}: *(.*)$`, 'm').exec(front)?.[1] ?? '';
      return {
        name: `${manifest.name}:${name}`,
        description: `(${manifest.name}) ${field('description')}`,
        argumentHint: field('argument-hint'),
        aliases: [name],
        skill: { allowedTools: field('allowed-tools'), isForked: field('context') === 'fork' },
      };
    });
  });
}
