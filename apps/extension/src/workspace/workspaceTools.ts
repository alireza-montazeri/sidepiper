import { realpath } from 'node:fs/promises';
import { DeleteFileSchema, EditFileSchema, isToolName, ListFilesSchema, ReadFileSchema, SearchTextSchema, WriteFileSchema } from '@sidepiper/protocol';
import * as z from 'zod';
import { fit } from './answer';
import { Refusal, resolvePath } from './projectPath';
import { listFiles } from './listFiles';
import { readFile } from './readFile';
import { searchText, Stopped } from './searchText';

export interface WorkspaceToolsOptions {
  /** Whether VS Code holds changes to this file, given by its real path, that the user hasn't saved. */
  readonly hasUnsavedChanges?: (file: string) => boolean;
}

/** What Claude is told. An error is something Claude should know went wrong, worded so that it knows what to do. */
export interface ToolOutcome {
  readonly text: string;
  readonly isError: boolean;
}

/** A call as it came from the server: the tool may be unknown, and the arguments are whatever Claude sent. */
export interface ToolCall {
  readonly tool: string;
  readonly args: unknown;
}

/**
 * Carries out Claude's tools in the project folder on this computer. Every call comes from the network, so this is what
 * keeps Claude inside the folder and away from files that usually hold passwords. Doesn't use VS Code, so it can be
 * tested alone.
 */
export class WorkspaceTools {
  readonly #root: string;
  readonly #hasUnsavedChanges: (file: string) => boolean;

  private constructor(root: string, { hasUnsavedChanges = () => false }: WorkspaceToolsOptions) {
    this.#root = root;
    this.#hasUnsavedChanges = hasUnsavedChanges;
  }

  /** Uses the folder's real name, so that every path is compared with what the system gives back. */
  static async open(folder: string, options: WorkspaceToolsOptions = {}): Promise<WorkspaceTools> {
    return new WorkspaceTools(await realpath(folder), options);
  }

  /** The signal is aborted when the user stops Claude. A stopped call ends at once, and its answer goes nowhere. */
  async run({ tool, args }: ToolCall, signal?: AbortSignal): Promise<ToolOutcome> {
    try {
      if (signal?.aborted === true) throw new Stopped();
      return { text: fit(await this.#answer(tool, args, signal)), isError: false };
    } catch (error) {
      if (error instanceof Refusal) return { text: fit(error.message), isError: true };
      throw error;
    }
  }

  async #answer(tool: string, args: unknown, signal: AbortSignal | undefined): Promise<string> {
    if (!isToolName(tool)) {
      throw new Refusal(`SidePiper on the user's computer doesn't have a tool called "${tool}". The user may need to update the SidePiper extension in VS Code.`);
    }
    switch (tool) {
      case 'read_file': {
        const { path, start_line: startLine = 1, line_count: lineCount } = parse(tool, ReadFileSchema, args);
        const file = await resolvePath(this.#root, path);
        return readFile({ file, startLine, lineCount, isUnsaved: this.#hasUnsavedChanges(file.absolute) });
      }
      case 'list_files': {
        const { path = '.' } = parse(tool, ListFilesSchema, args);
        return listFiles(await resolvePath(this.#root, path));
      }
      case 'search_text': {
        const { text, path = '.' } = parse(tool, SearchTextSchema, args);
        return searchText({ folder: await resolvePath(this.#root, path), text, signal });
      }
      case 'write_file':
        parse(tool, WriteFileSchema, args);
        throw new Refusal(NOT_YET);
      case 'edit_file':
        parse(tool, EditFileSchema, args);
        throw new Refusal(NOT_YET);
      case 'delete_file':
        parse(tool, DeleteFileSchema, args);
        throw new Refusal(NOT_YET);
    }
  }
}

const NOT_YET = "SidePiper on the user's computer can't change files yet, so nothing was changed. Tell the user step by step what to change instead.";

/** Claude sees what was wrong, so that it can call again with better arguments. */
function parse<Schema extends z.ZodType>(tool: string, schema: Schema, args: unknown): z.infer<Schema> {
  const parsed = schema.safeParse(args);
  if (!parsed.success) throw new Refusal(`The arguments for ${tool} aren't right:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
