import type { Problem } from '../../src/panel/messages';
import { WHO_ACTS } from './whoActs';

export function ProblemText({ problem }: { readonly problem: Problem }) {
  return (
    <div className="problem">
      <p className="summary">{problem.summary}</p>
      <p>{WHO_ACTS[problem.actor]}</p>
      {/* The server's own words may say all in one sentence. */}
      {problem.nextStep !== '' && <p>{problem.nextStep}</p>}
    </div>
  );
}
