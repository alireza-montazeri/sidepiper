import { readFile, realpath } from 'node:fs/promises';
import { Refusal, resolvePath } from './projectPath';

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

  private constructor(root: string) {
    this.#root = root;
  }

  /** Uses the folder's real name, so that every path is compared with what the system gives back. */
  static async open(folder: string): Promise<WorkspaceTools> {
    return new WorkspaceTools(await realpath(folder));
  }

  async run({ args }: ToolCall): Promise<ToolOutcome> {
    try {
      const { path } = args as { path: string };
      const file = await resolvePath(this.#root, path);
      return { text: await readFile(file.absolute, 'utf8'), isError: false };
    } catch (error) {
      if (error instanceof Refusal) return { text: error.message, isError: true };
      throw error;
    }
  }
}
