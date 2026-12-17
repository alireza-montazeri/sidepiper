import type { ConnectionView, Problem } from '../../src/panel/messages';
import { tell } from '../host';
import { ProblemText } from '../shared/ProblemText';
import { Warning } from '../shared/Warning';

const KEY_NOT_SAVED: Problem = {
  summary: "VS Code couldn't save your access key.",
  nextStep: 'SidePiper works until you close VS Code. Keep the key, because you will have to enter it again next time.',
  field: null,
};

/** What to say while there is nothing to enter. */
export function ConnectionNotice({ connection }: { readonly connection: ConnectionView }) {
  switch (connection.status) {
    case 'notConnected':
    case 'connecting':
      return null;
    case 'connected':
      return (
        <div className="notice">
          {!connection.isKeySaved && (
            <Warning>
              <ProblemText problem={KEY_NOT_SAVED} />
            </Warning>
          )}
          <p>SidePiper is ready. Conversations arrive in a later version.</p>
        </div>
      );
    case 'reconnecting':
      return (
        <div className="notice">
          {connection.problem && <ProblemText problem={connection.problem} />}
          <p>SidePiper keeps trying by itself.</p>
          {connection.problem && <ChangeServer />}
        </div>
      );
    case 'stopped':
      return (
        <div className="notice">
          <ProblemText problem={connection.problem} />
          <button
            type="button"
            onClick={() => {
              tell({ type: 'tryAgain' });
            }}
          >
            Try again
          </button>
          <ChangeServer />
        </div>
      );
  }
}

function ChangeServer() {
  return (
    <button
      type="button"
      className="secondary"
      onClick={() => {
        tell({ type: 'changeServer' });
      }}
    >
      Change server
    </button>
  );
}
