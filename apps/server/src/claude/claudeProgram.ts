/** How to start Claude Code. */
export interface ClaudeProgram {
  readonly command: string;
  /** Come before every other argument. */
  readonly args: readonly string[];
}

/**
 * Leaves out the Claude settings of the owner and of any folder. They could add tools, or change how Claude is paid for.
 * Every start needs this, also the ones that only ask for the status: without it, Claude describes a different sign-in
 * than the one conversations use.
 */
export const WITHOUT_SETTINGS = ['--setting-sources', ''] as const;
