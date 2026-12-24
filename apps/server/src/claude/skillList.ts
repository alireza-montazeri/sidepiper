import { spawn } from 'node:child_process';
import { MAX_SKILLS, SkillNameSchema } from '@sidepiper/protocol';
import * as z from 'zod';
import { parseJson } from '../parseJson';
import { askClaude } from './askClaude';
import type { ClaudeProgram } from './claudeProgram';
import { CONVERSATION_ENVIRONMENT, skillListArguments } from './conversationArguments';
import { enabledPlugins, filesOf, mayGrantTools, PERSONAL, readPlugin, wrapPersonalSkills, type Plugin } from './installedSkills';
import { cut, type OfferedSkill, type SkillSet } from './skillSet';

/** Together with the check of the sign-in, which runs at the same time, health still answers before the extension gives up. */
const TIME_LIMIT_MS = 10_000;

/** Requests that come close together share one check. */
const KEEP_RESULT_MS = 10_000;

/**
 * Those of Claude Code's own that work here (D-128), in the order they are offered. The others change its settings, need a
 * terminal, a sign-in or files of the server, or start work in the cloud.
 */
const OWN_SKILLS = ['code-review', 'simplify', 'verify', 'run', 'init', 'dataviz', 'claude-api'];

const CommandSchema = z.object({
  name: z.string(),
  description: z.string().catch(''),
  /** Shorter, for people. Only some of Claude Code's own have one. */
  menuDescription: z.string().optional().catch(undefined),
  argumentHint: z.string().catch(''),
  aliases: z.array(z.string()).catch([]),
  builtin: z.boolean().catch(false),
});

/** The only part taken from Claude's answer. It also names the account. */
const AnswerSchema = z.object({ type: z.literal('control_response'), response: z.object({ response: z.object({ commands: z.array(CommandSchema) }) }) });

/** Also a refusal, from one that doesn't know the question. */
const AnyAnswerSchema = z.object({ type: z.literal('control_response') });

export interface SkillListOptions {
  readonly program: ClaudeProgram;
  readonly dataDir: string;
  /** Where the owner's own skills are, as Claude Code has it: "~/.claude/skills". */
  readonly skillsFolder: string;
}

/** Finds out which skills Claude Code has on this server, without sending it a message. */
export class SkillList {
  readonly #options: SkillListOptions;
  readonly #stopped = new AbortController();
  #latest: Promise<SkillSet | undefined> | undefined;
  #known: SkillSet | undefined;

  constructor(options: SkillListOptions) {
    this.#options = options;
  }

  /** What the last check found. Undefined before the first, and with a Claude Code that can't say. The same object until something changes. */
  get known(): SkillSet | undefined {
    return this.#known;
  }

  /** Looks again, unless it just did. Every connection of an extension asks. */
  current(): Promise<SkillSet | undefined> {
    this.#latest ??= this.#check()
      .catch(() => undefined)
      .then((found) => {
        // One that took too long doesn't mean that the skills are gone.
        if (found && JSON.stringify(found) !== JSON.stringify(this.#known)) this.#known = found;
        setTimeout(() => {
          this.#latest = undefined;
        }, KEEP_RESULT_MS).unref();
        return this.#known;
      });
    return this.#latest;
  }

  /** Ends a check that is still running, so that no Claude outlives the server. */
  stop(): void {
    this.#stopped.abort();
  }

  #check(): Promise<SkillSet | undefined> {
    const limit = new AbortController();
    // Also after an answer, for a Claude that doesn't end by itself then.
    setTimeout(() => {
      limit.abort();
    }, TIME_LIMIT_MS).unref();
    return this.#ask(AbortSignal.any([limit.signal, this.#stopped.signal]));
  }

  async #ask(signal: AbortSignal): Promise<SkillSet | undefined> {
    const { program, dataDir, skillsFolder } = this.#options;
    // One after the other, because the check of the sign-in starts Claude twice at the same time.
    const { output } = await askClaude(program, ['plugin', 'list', '--json'], { cwd: dataDir, signal, withSettings: true });
    const personal = await wrapPersonalSkills(skillsFolder, dataDir).catch((error: unknown) => {
      console.warn(`Couldn't offer the skills in ${skillsFolder} (${error instanceof Error ? error.message : 'unknown'}). Check that this user can write to ${dataDir}.`);
      return undefined;
    });
    const plugins = (await Promise.all([...(personal === undefined ? [] : [personal]), ...enabledPlugins(output)].map(readPlugin))).filter((plugin) => plugin !== null);
    const commands = await askForCommands(program, plugins.map(({ folder }) => folder), dataDir, signal);
    return commands && toSkillSet(commands, plugins);
  }
}

type Command = z.infer<typeof CommandSchema>;

/** Claude Code lists its commands before it is given any message, so this costs nothing and works without a sign-in. */
function askForCommands({ command, args }: ClaudeProgram, plugins: readonly string[], cwd: string, signal: AbortSignal): Promise<Command[] | undefined> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args, ...skillListArguments(plugins)], { cwd, env: { ...process.env, ...CONVERSATION_ENVIRONMENT }, signal, killSignal: 'SIGKILL', windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let unfinished = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text: string) => {
      const lines = (unfinished + text).split('\n');
      unfinished = lines.pop() ?? '';
      for (const line of lines) {
        const json = parseJson(line);
        if (!AnyAnswerSchema.safeParse(json).success) continue;
        resolve(AnswerSchema.safeParse(json).data?.response.response.commands);
        // It would wait for a message now.
        child.stdin.end();
      }
    });
    child.stdin.on('error', () => undefined);
    child.on('error', () => {
      resolve(undefined);
    });
    child.on('close', () => {
      resolve(undefined);
    });
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'skills', request: { subtype: 'initialize' } })}\n`);
  });
}

function toSkillSet(commands: readonly Command[], plugins: readonly Plugin[]): SkillSet {
  const own = OWN_SKILLS.flatMap((name) => commands.filter((command) => command.builtin && command.name === name));
  const installed = commands
    .filter(({ builtin }) => !builtin)
    .map((command) => ({ command, name: shortName(command.name, commands) }))
    .filter(({ name, command }) => SkillNameSchema.safeParse(name).success && SkillNameSchema.safeParse(command.name).success)
    .sort((first, second) => first.name.localeCompare(second.name));
  const offered = [...own.map((command) => ({ command, name: command.name })), ...installed].slice(0, MAX_SKILLS).map(({ command, name }): OfferedSkill => {
    const { description, menuDescription, argumentHint: hint, aliases, builtin } = command;
    return { name, description: cut(oneLine(menuDescription ?? description), 299), hint: cut(oneLine(hint), 199), command: command.name, aliases, ...(builtin ? { files: [], mayGrantTools: false } : originOf(command.name, plugins)) };
  });
  return {
    offered,
    switchedOff: commands.filter(({ name, builtin }) => builtin && !OWN_SKILLS.includes(name)).map(({ name }) => name),
    plugins: plugins.map(({ folder }) => folder),
    folders: plugins.flatMap(({ files }) => files.flatMap(({ folder }) => (folder === undefined ? [] : [folder]))),
  };
}

/** The owner's own skills go by their name alone, as in Claude Code, unless one of its commands is called the same. */
function shortName(name: string, commands: readonly Command[]): string {
  const short = name.startsWith(`${PERSONAL}:`) ? name.slice(PERSONAL.length + 1) : name;
  return commands.some((command) => command.name === short) ? name : short;
}

function originOf(command: string, plugins: readonly Plugin[]): Pick<OfferedSkill, 'files' | 'mayGrantTools'> {
  const possible = plugins.filter(({ name }) => command.startsWith(`${name}:`));
  // The older kind can be in folders, whose names come in between.
  const skill = command.split(':').at(-1) ?? '';
  return {
    files: possible.flatMap(({ files }) => filesOf(files, skill)).map(({ path, changedAt }) => ({ path, changedAt })),
    mayGrantTools: possible.length === 0 || possible.some((plugin) => mayGrantTools(plugin, skill)),
  };
}

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}
