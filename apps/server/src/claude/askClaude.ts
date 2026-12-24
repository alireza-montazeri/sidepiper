import { execFile } from 'node:child_process';
import { WITHOUT_SETTINGS, type ClaudeProgram } from './claudeProgram';

export interface ClaudeAnswer {
  readonly installed: boolean;
  /** Empty if Claude said nothing before it was stopped. */
  readonly output: string;
}

/** Runs Claude for one short answer that has nothing to do with a conversation. The signal ends it at once. */
export function askClaude(
  { command, args }: ClaudeProgram,
  question: readonly string[],
  { cwd, signal, withSettings = false }: { cwd: string; signal: AbortSignal; /** Only for what the owner switched on or off. */ withSettings?: boolean },
): Promise<ClaudeAnswer> {
  return new Promise((resolve) => {
    const options = { cwd, signal, killSignal: 'SIGKILL', windowsHide: true } as const;
    execFile(command, [...args, ...(withSettings ? [] : WITHOUT_SETTINGS), ...question], options, (error, output) => {
      // Any other failure can still come with an answer: Claude exits with code 1 to say that it is signed out.
      resolve({ installed: error?.code !== 'ENOENT', output });
    });
  });
}
