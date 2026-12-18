import type { Problem } from '../../src/panel/messages';

export function ProblemText({ problem }: { readonly problem: Problem }) {
  return (
    <div className="problem">
      <p className="summary">{problem.summary}</p>
      {/* The server's own words may say all in one sentence. */}
      {problem.nextStep !== '' && <p>{problem.nextStep}</p>}
    </div>
  );
}
