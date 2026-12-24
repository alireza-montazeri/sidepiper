import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProjectEnvironmentSchema, ProjectIdSchema, SessionHistorySchema } from '@sidepiper/protocol';
import * as z from 'zod';
import { DEFAULT_EFFORT, isOfferedEffort, isOfferedModel, MODELS } from '../claude/models';
import { parseJson } from '../parseJson';
import { StartupError } from '../startupError';

/** Everything that is kept of one conversation. It is "working" in here if the server stopped in the middle of a reply. */
export const SavedSessionSchema = SessionHistorySchema.extend({
  project: ProjectIdSchema,
  /**
   * Whether Claude Code has saved the conversation too. "likely" once it began to answer, because it saves the
   * conversation about then. "surely" once it finished a reply, or said that it had the conversation.
   */
  knownToClaude: z.enum(['no', 'likely', 'surely']),
  /** What the user saw of the last reply if it was cut off and Claude doesn't know it. Claude is told with the next message. */
  lostText: z.string(),
  /** What Claude is told about the user's computer. Only in Code mode. */
  env: ProjectEnvironmentSchema.optional(),
});

export type SavedSession = z.infer<typeof SavedSessionSchema>;

const FILE = 'session.json';

/** Finds every conversation in its own folder. One that can't be read is left alone, so that the owner can still save it. */
export function loadSessions(folder: string): SavedSession[] {
  let names: string[];
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    names = readdirSync(folder);
  } catch (error) {
    throw new StartupError(
      `Couldn't open the conversations in ${folder} (${reasonOf(error)}). Check that this user owns that folder, or choose another one with --data.`,
    );
  }
  return names.flatMap((name) => loadSession(join(folder, name), name) ?? []);
}

function loadSession(folder: string, id: string): SavedSession | undefined {
  const file = join(folder, FILE);
  // Either there never was a conversation here, or it was deleted and something else stayed behind.
  if (!existsSync(file)) return undefined;
  const saved = SavedSessionSchema.safeParse(parseJson(readIfPossible(file)));
  if (saved.success && saved.data.session.id === id) return withOfferedChoice(saved.data);
  // Not a word about what is wrong with it, because that would quote the conversation.
  console.warn(`Left out a conversation, because its file is damaged or can't be read: ${file}. Restore it from a backup, or delete it.`);
  return undefined;
}

/** The model and the effort become arguments for Claude, and one that another version offered may be unknown here. */
function withOfferedChoice(saved: SavedSession): SavedSession {
  const { model, effort = DEFAULT_EFFORT } = saved.session;
  const choice = { model: isOfferedModel(model) ? model : MODELS[0], effort: isOfferedEffort(effort) ? effort : DEFAULT_EFFORT };
  return { ...saved, session: { ...saved.session, ...choice } };
}

function readIfPossible(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export function saveSession(folder: string, session: SavedSession): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  replaceFile(join(folder, FILE), JSON.stringify(session));
}

/**
 * Written next to the file first, so that a crash halfway leaves the last whole version. Renaming replaces it in one go.
 * A file left there from before is deleted first: writing into it would keep whoever may read it, or write through a
 * link to somewhere else.
 */
export function replaceFile(file: string, contents: string): void {
  const next = `${file}.new`;
  rmSync(next, { force: true });
  writeFileSync(next, contents, { mode: 0o600, flag: 'wx', flush: true });
  renameSync(next, file);
}

/** Without this file the conversation doesn't exist any more, whatever else is still in its folder. */
export function deleteSession(folder: string): void {
  rmSync(join(folder, FILE), { force: true });
}

export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
