import type { Problem } from '../../src/panel/messages';

export function ProblemText({ problem }: { readonly problem: Problem }) {
  return (
    <div className="problem">
      <p className="summary">{problem.summary}</p>
      <p>{problem.nextStep}</p>
    </div>
  );
}
