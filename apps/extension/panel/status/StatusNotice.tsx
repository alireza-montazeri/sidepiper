import type { Billing, SignInEnds } from '@sidepiper/protocol';
import type { ClaudeView, ConnectionView, Problem } from '../../src/panel/messages';
import { tell, usePanel } from '../host';
import { CopyDetails } from '../shared/CopyDetails';
import { ProblemText } from '../shared/ProblemText';
import { Warning } from '../shared/Warning';

const KEY_NOT_SAVED: Problem = {
  summary: "VS Code couldn't save your access key.",
  nextStep: 'SidePiper works until you close VS Code. Keep the key, because you will have to enter it again next time.',
  field: null,
  actor: 'user',
  kind: 'keyNotSaved',
};

/** Sending still works, because the state can be out of date, and the reply would say the same if it isn't. */
const CLAUDE_PROBLEMS: Readonly<Record<Exclude<ClaudeView['state'], 'signedIn'>, Problem>> = {
  notInstalled: {
    summary: "Claude Code isn't installed on the server, or the server can't find it.",
    nextStep: 'Ask whoever set up the server to install it there and sign in. Then press Check again.',
    field: null,
    actor: 'owner',
    kind: 'claudeNotInstalled',
  },
  signedOut: {
    summary: "Claude Code isn't signed in on the server.",
    nextStep: 'Ask whoever set up the server to sign it in there. Then press Check again.',
    field: null,
    actor: 'owner',
    kind: 'claudeSignedOut',
  },
  unknown: {
    summary: "SidePiper couldn't check Claude Code on the server.",
    nextStep: 'Press Check again. If this stays, ask whoever set up the server to check that the claude program works there.',
    field: null,
    actor: 'owner',
    kind: 'claudeUnchecked',
  },
};

/** How far ahead the end of the sign-in is warned of: enough for whoever set up the server to find the time. */
const WARN_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Null if there is nothing to warn of yet. Each new state from the extension draws it again, at least once an hour
 * (DESIGN D-99), so the time it is drawn at is close enough.
 */
function signInEnding({ earliest }: SignInEnds, now = Date.now()): Problem | null {
  if (earliest - now > WARN_BEFORE_MS) return null;
  if (earliest <= now) {
    return {
      summary: "Claude Code's sign-in on the server can end any day now.",
      nextStep: 'Ask whoever set up the server to sign Claude Code in again soon. Until it ends, everything works.',
      field: null,
      actor: 'owner',
      kind: 'signInEndsAnyDay',
    };
  }
  const day = new Date(earliest).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  return {
    summary: `Claude Code's sign-in on the server ends soon, on ${day} at the earliest.`,
    nextStep: 'Ask whoever set up the server to sign Claude Code in again before then. Until it ends, everything works.',
    field: null,
    actor: 'owner',
    kind: 'signInEndsSoon',
  };
}

/** Only to inform: nothing is wrong, and nothing stops working (DESIGN D-11). */
const BILLING_NOTICES: Readonly<Record<Exclude<Billing, 'subscription'>, readonly [string, string]>> = {
  apiKey: [
    'Claude Code on the server uses an API key.',
    "Each message is charged to that key's account, apart from any Claude plan. If that isn't what you want, ask whoever set up the server.",
  ],
  other: [
    "Claude Code on the server is signed in in a way SidePiper can't name, such as through a cloud provider.",
    "Its use may be charged to that account. If you aren't sure, ask whoever set up the server.",
  ],
};

interface StatusNoticeProps {
  /** As the extension says, if not given. */
  readonly connection?: ConnectionView;
  /** False where Change server is always there. */
  readonly offersServer?: boolean;
}

/**
 * The one notice that matters most while there is nothing to enter: the connection first, then Claude on the server,
 * the end of its sign-in, how it is billed, and last the key. Always in the page, so that a screen reader says a new problem once, and an unchanged one not again.
 */
export function StatusNotice({ connection: given, offersServer = true }: StatusNoticeProps) {
  const { state } = usePanel();
  const connection = given ?? state?.connection;
  return (
    <div role="status" aria-label="Notice">
      {connection && <Notice connection={connection} offersServer={offersServer} />}
    </div>
  );
}

function Notice({ connection, offersServer }: { readonly connection: ConnectionView; readonly offersServer: boolean }) {
  switch (connection.status) {
    case 'notConnected':
    case 'connecting':
      return null;
    case 'connected': {
      const { claude, isKeySaved } = connection;
      if (claude.state !== 'signedIn') {
        return (
          <div className="notice">
            <ProblemText problem={CLAUDE_PROBLEMS[claude.state]} canCopy={false} />
            <button
              type="button"
              onClick={() => {
                tell({ type: 'checkClaude' });
              }}
            >
              Check again
            </button>
            <CopyDetails />
          </div>
        );
      }
      const ending = claude.signInEnds && signInEnding(claude.signInEnds);
      if (ending) {
        return (
          <div className="notice">
            <ProblemText problem={ending} />
          </div>
        );
      }
      const { billing } = claude;
      if (billing !== 'subscription' && !claude.isBillingSeen) {
        const [summary, more] = BILLING_NOTICES[billing];
        return (
          <div className="notice">
            <p className="summary">{summary}</p>
            <p>{more}</p>
            <button
              type="button"
              onClick={() => {
                tell({ type: 'putAwayBilling', billing });
              }}
            >
              OK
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
          {connection.problem && <ProblemText problem={connection.problem} canCopy={false} />}
          <p>SidePiper keeps trying by itself.</p>
          {connection.problem && offersServer && <ChangeServer />}
          {connection.problem && <CopyDetails />}
        </div>
      );
    case 'stopped':
      return (
        <div className="notice">
          <ProblemText problem={connection.problem} canCopy={false} />
          <button
            type="button"
            onClick={() => {
              tell({ type: 'tryAgain' });
            }}
          >
            Try again
          </button>
          {offersServer && <ChangeServer />}
          <CopyDetails />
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
