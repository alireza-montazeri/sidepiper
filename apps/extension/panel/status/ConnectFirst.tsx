import type { Problem } from '../../src/panel/messages';
import { tell } from '../host';
import { ProblemText } from '../shared/ProblemText';

/** In place of the tabs while there is no server. The form for it is in the connection view, on the left. */
export function ConnectFirst({ problem }: { readonly problem: Problem | null }) {
  return (
    <div className="notice">
      {problem ? <ProblemText problem={problem} /> : <p>SidePiper isn't connected to a server yet.</p>}
      <button
        type="button"
        onClick={() => {
          tell({ type: 'showConnection' });
        }}
      >
        Connect to your server
      </button>
    </div>
  );
}
