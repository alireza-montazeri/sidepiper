import type { ConnectionView } from '../../src/panel/messages';
import { tell } from '../host';
import { ProblemText } from '../shared/ProblemText';

/** What to say while there is nothing to enter. */
export function ConnectionNotice({ connection }: { readonly connection: ConnectionView }) {
  switch (connection.status) {
    case 'notConnected':
    case 'connecting':
      return null;
    case 'connected':
      return <p>SidePiper is ready. Conversations arrive in a later version.</p>;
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
