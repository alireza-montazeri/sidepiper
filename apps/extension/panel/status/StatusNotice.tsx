import type { ClaudeView, ConnectionView, Problem } from '../../src/panel/messages';
import { tell, usePanel } from '../host';
import { ProblemText } from '../shared/ProblemText';
import { Warning } from '../shared/Warning';

const KEY_NOT_SAVED: Problem = {
  summary: "VS Code couldn't save your access key.",
  nextStep: 'SidePiper works until you close VS Code. Keep the key, because you will have to enter it again next time.',
  field: null,
  actor: 'user',
};

/** Sending still works, because the state can be out of date, and the reply would say the same if it isn't. */
const CLAUDE_PROBLEMS: Readonly<Record<Exclude<ClaudeView['state'], 'signedIn'>, Problem>> = {
  notInstalled: {
    summary: "Claude Code isn't installed on the server, or the server can't find it.",
    nextStep: 'Ask whoever set up the server to install it there and sign in. Then press Check again.',
    field: null,
    actor: 'owner',
  },
  signedOut: {
    summary: "Claude Code isn't signed in on the server.",
    nextStep: 'Ask whoever set up the server to sign it in there. Then press Check again.',
    field: null,
    actor: 'owner',
  },
  unknown: {
    summary: "SidePiper couldn't check Claude Code on the server.",
    nextStep: 'Press Check again. If this stays, ask whoever set up the server to check that the claude program works there.',
    field: null,
    actor: 'owner',
  },
};

interface StatusNoticeProps {
  /** As the extension says, if not given. */
  readonly connection?: ConnectionView;
}

/**
 * The one problem that matters most while there is nothing to enter: the connection first, then Claude on the server,
 * then the key. Always in the page, so that a screen reader says a new problem once, and an unchanged one not again.
 */
export function StatusNotice({ connection: given }: StatusNoticeProps) {
  const { state } = usePanel();
  const connection = given ?? state?.connection;
  return (
    <div role="status" aria-label="Notice">
      {connection && <Notice connection={connection} />}
    </div>
  );
}

function Notice({ connection }: { readonly connection: ConnectionView }) {
  switch (connection.status) {
    case 'notConnected':
    case 'connecting':
      return null;
    case 'connected': {
      const { claude, isKeySaved } = connection;
      if (claude.state !== 'signedIn') {
        return (
          <div className="notice">
            <ProblemText problem={CLAUDE_PROBLEMS[claude.state]} />
            <button
              type="button"
              onClick={() => {
                tell({ type: 'checkClaude' });
              }}
            >
              Check again
            </button>
          </div>
        );
      }
      return isKeySaved ? null : (
        <div className="notice">
          <Warning>
            <ProblemText problem={KEY_NOT_SAVED} />
          </Warning>
        </div>
      );
    }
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
