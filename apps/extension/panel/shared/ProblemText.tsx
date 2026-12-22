import type { Problem } from '../../src/panel/messages';
import { CopyDetails } from './CopyDetails';
import { WHO_ACTS } from './whoActs';

interface ProblemTextProps {
  readonly problem: Problem;
  /** False for what the panel refuses itself, such as a file too large: the details know nothing of it. */
  readonly canCopy?: boolean;
}

export function ProblemText({ problem, canCopy = true }: ProblemTextProps) {
  return (
    <div className="problem">
      <p className="summary">{problem.summary}</p>
      <p>{WHO_ACTS[problem.actor]}</p>
      {/* The server's own words may say all in one sentence. */}
      {problem.nextStep !== '' && <p>{problem.nextStep}</p>}
      {canCopy && <CopyDetails />}
    </div>
  );
}
