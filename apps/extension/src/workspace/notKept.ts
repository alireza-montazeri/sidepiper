import { codeOf } from './projectFiles';
import { Refusal } from './projectPath';

/**
 * Something SidePiper keeps in VS Code's data folder couldn't be written. Only the system can say that the drive is full.
 * Anything else is worded as what it is, with the system's code, because asking for space then sends the user the wrong way.
 */
export function notKept(failed: string, soWhat: string, error: unknown): Refusal {
  const code = codeOf(error);
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return new Refusal(`${failed}, because the drive with VS Code's data is full, ${soWhat}. Ask the user to make space on it, then try again.`);
  }
  return new Refusal(
    `${failed}, ${soWhat} (the system said ${code ?? 'nothing more'}). Try it once more. If it fails again, ask the user to check that VS Code can write to its data folder.`,
  );
}
