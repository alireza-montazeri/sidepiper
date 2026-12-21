import { realpath } from 'node:fs/promises';
import {
  DeleteFileSchema,
  EditFileSchema,
  isToolName,
  ListFilesSchema,
  ReadFileSchema,
  SearchTextSchema,
  WriteFileSchema,
  type StepOutcome,
  type ToolCallEvent,
} from '@sidepiper/protocol';
import * as z from 'zod';
import { fit } from './answer';
import type { Changes } from './changes';
import { listFiles } from './listFiles';
import { isSame, planEdit, planWrite, type Plan, type PlanOptions } from './planChange';
import { hashOf } from './projectFiles';
import { cantChange, Refusal, resolvePath, type ProjectPath } from './projectPath';
import { readFile } from './readFile';
import { searchText, Stopped } from './searchText';
import type { SeenFiles } from './seenFiles';

export interface WorkspaceToolsOptions {
  /** Whether VS Code holds changes to this file, given by its real path, that the user hasn't saved. */
  readonly hasUnsavedChanges?: (file: string) => boolean;
  /** Makes the changes and keeps the originals. */
  readonly changes: Changes;
  /** What Claude has read so far. */
  readonly seen: SeenFiles;
}

/** What Claude is told. An error is something Claude should know went wrong, worded so that it knows what to do. */
export interface ToolOutcome {
  readonly text: string;
  readonly isError: boolean;
  /** What became of the file, for the step in the conversation. */
  readonly outcome?: StepOutcome;
}

/** A call as it came from the server: the tool may be unknown, and the arguments are whatever Claude sent. */
export type ToolCall = Pick<ToolCallEvent, 'sessionId' | 'callId' | 'tool' | 'args'>;

/**
 * Carries out Claude's tools in the project folder on this computer. Every call comes from the network, so this is what
 * keeps Claude inside the folder and away from files that usually hold passwords. Doesn't use VS Code, so it can be
 * tested alone.
 */
export class WorkspaceTools {
  readonly #root: string;
  readonly #hasUnsavedChanges: (file: string) => boolean;
  readonly #changes: Changes;
  readonly #seen: SeenFiles;

  private constructor(root: string, { hasUnsavedChanges = () => false, changes, seen }: WorkspaceToolsOptions) {
    this.#root = root;
    this.#hasUnsavedChanges = hasUnsavedChanges;
    this.#changes = changes;
    this.#seen = seen;
  }

  /** Uses the folder's real name, so that every path is compared with what the system gives back. */
  static async open(folder: string, options: WorkspaceToolsOptions): Promise<WorkspaceTools> {
    return new WorkspaceTools(await realpath(folder), options);
  }

  /** The signal is aborted when the user stops Claude. A stopped call ends at once, and its answer goes nowhere. */
  async run(call: ToolCall, signal?: AbortSignal): Promise<ToolOutcome> {
    try {
      if (signal?.aborted === true) throw new Stopped();
      const answer = await this.#answer(call, signal);
      return typeof answer === 'string' ? { text: fit(answer), isError: false } : { ...answer, text: fit(answer.text) };
    } catch (error) {
      if (error instanceof Refusal) return { text: fit(error.message), isError: true };
      throw error;
    }
  }

  async #answer(call: ToolCall, signal: AbortSignal | undefined): Promise<string | ToolOutcome> {
    const { sessionId, tool, args } = call;
    if (!isToolName(tool)) {
      throw new Refusal(`SidePiper on the user's computer doesn't have a tool called "${tool}". The user may need to update the SidePiper extension in VS Code.`);
    }
    switch (tool) {
      case 'read_file': {
        const { path, start_line: startLine = 1, line_count: lineCount } = parse(tool, ReadFileSchema, args);
        const file = await resolvePath(this.#root, path);
        const { text, seen } = await readFile({ file, startLine, lineCount, isUnsaved: this.#hasUnsavedChanges(file.absolute) });
        this.#seen.read(sessionId, this.#inProject(file), seen);
        return text;
      }
      case 'list_files': {
        const { path = '.' } = parse(tool, ListFilesSchema, args);
        return listFiles(await resolvePath(this.#root, path));
      }
      case 'search_text': {
        const { text, path = '.' } = parse(tool, SearchTextSchema, args);
        return searchText({ folder: await resolvePath(this.#root, path), text, signal });
      }
      case 'write_file': {
        const wanted = parse(tool, WriteFileSchema, args);
        return this.#change(call, (options) => planWrite(wanted, options));
      }
      case 'edit_file': {
        const wanted = parse(tool, EditFileSchema, args);
        return this.#change(call, (options) => planEdit(wanted, options));
      }
      case 'delete_file':
        parse(tool, DeleteFileSchema, args);
        throw new Refusal(NOT_YET);
    }
  }

  async #change({ sessionId, callId }: ToolCall, plan: (options: PlanOptions) => Promise<Plan>): Promise<ToolOutcome> {
    // VS Code may have closed after the change, but before the server had the answer.
    const made = this.#changes.madeBy(sessionId, callId);
    if (made !== null) return { text: `This was already done: the file was ${made}.`, isError: false, outcome: made };
    const options: PlanOptions = {
      root: this.#root,
      hasUnsavedChanges: this.#hasUnsavedChanges,
      knowledge: (file, { bytes }) => this.#seen.knowledge(sessionId, this.#inProject(file), hashOf(bytes)),
    };
    return this.#changes.exclusively(async () => {
      const { file, newFolders, before, after, isKnown, places } = await plan(options);
      if (isSame(before?.bytes ?? null, after)) return { text: `${file.relative} already holds exactly this, so nothing was changed.`, isError: false };
      try {
        await this.#changes.make({
          ...this.#inProject(file),
          conversation: sessionId,
          call: callId,
          before,
          after,
          newFolders,
          check: async () => {
            // Someone else may have changed the file since it was read a moment ago.
            const now = await plan(options);
            if (!isSame(now.before?.bytes ?? null, before?.bytes ?? null)) throw new Refusal(`${file.relative} has just changed, so nothing was changed. Read it again first.`);
          },
        });
      } catch (error) {
        throw cantChange(file.relative, error);
      }
      if (after && isKnown) this.#seen.knows(sessionId, this.#inProject(file), hashOf(after));
      const outcome = before === null ? 'created' : after === null ? 'deleted' : 'changed';
      const [first = '', ...rest] = outcome;
      const where = places > 1 ? ` in ${String(places)} places` : '';
      return { text: `${first.toUpperCase()}${rest.join('')} ${file.relative}${where}.`, isError: false, outcome };
    });
  }

  #inProject({ relative: path }: ProjectPath): { root: string; path: string } {
    return { root: this.#root, path };
  }
}

const NOT_YET = "SidePiper on the user's computer can't change files yet, so nothing was changed. Tell the user step by step what to change instead.";

/** Claude sees what was wrong, so that it can call again with better arguments. */
function parse<Schema extends z.ZodType>(tool: string, schema: Schema, args: unknown): z.infer<Schema> {
  const parsed = schema.safeParse(args);
  if (!parsed.success) throw new Refusal(`The arguments for ${tool} aren't right:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
