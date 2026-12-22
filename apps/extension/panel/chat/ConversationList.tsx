import type { SessionMode } from '@sidepiper/protocol';
import { useId } from 'react';
import type { ListedConversation } from '../../src/panel/messages';
import { visible } from '../../src/text/visible';
import { tell, usePanel } from '../host';
import { ProblemText } from '../shared/ProblemText';

export const UNTITLED = 'Untitled conversation';

interface ConversationListProps {
  readonly mode: SessionMode;
  /** The user opened a conversation, or wants to go back to the one that is open. */
  readonly onDone?: (how: 'opened' | 'closed') => void;
}

/** This folder's past conversations of one tab, to open or delete. The extension asks before it deletes one. */
export function ConversationList({ mode, onDone }: ConversationListProps) {
  const { state } = usePanel();
  const titleId = useId();
  if (!state) return null;
  const { conversations, conversation, notice, send } = state[mode];
  const asking = new Set(mode === 'code' ? state.work.asking : []);
  // Only the open conversation can show what became of a message on its way.
  const isSending = send?.status === 'sending';

  return (
    <section
      className="conversation-list"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onDone?.('closed');
      }}
    >
      <div className="list-head">
        <h2 id={titleId}>Conversations in this folder</h2>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            onDone?.('closed');
          }}
        >
          Close
        </button>
      </div>
      <p className="list-note">Each folder you open in VS Code has its own.</p>
      {/* Always there, because a screen reader only announces what changes inside it. */}
      <div role="status">
        {notice && (
          <div className="chat-notice">
            <ProblemText problem={notice} />
          </div>
        )}
      </div>
      {isSending && <p className="list-note">You can open another conversation once your message has reached the server.</p>}
      {conversations === null ? (
        <p className="loading">Loading the list…</p>
      ) : conversations.length === 0 ? (
        <p className="loading">No conversations yet. Send a message to start one.</p>
      ) : (
        <ul className="conversations">
          {conversations.map((listed) => (
            <Listed
              key={listed.id}
              conversation={listed}
              isOpen={listed.id === conversation?.id}
              canOpen={!isSending}
              isAsking={asking.has(listed.id)}
              onOpen={() => {
                tell({ type: 'open', mode, id: listed.id });
                onDone?.('opened');
              }}
              onDelete={() => {
                tell({ type: 'delete', mode, id: listed.id });
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface ListedProps {
  readonly conversation: ListedConversation;
  readonly isOpen: boolean;
  readonly canOpen: boolean;
  /** Claude waits there for the user to decide something. */
  readonly isAsking: boolean;
  readonly onOpen: () => void;
  readonly onDelete: () => void;
}

function Listed({ conversation: { title, updated, status, lastRequest }, isOpen, canOpen, isAsking, onOpen, onDelete }: ListedProps) {
  // The server's words, so a character that shows as nothing, or turns the text around, shows and is read as a code.
  const name = title === '' ? UNTITLED : visible(title);
  const state = isAsking ? 'Waiting for your answer' : status === 'working' ? 'Claude is working' : lastRequest === 'failed' ? 'The last request failed' : null;
  return (
    <li>
      {/* Not "disabled", which would take the keyboard focus away. */}
      <button
        type="button"
        className="open"
        aria-current={isOpen ? 'true' : undefined}
        aria-disabled={!canOpen}
        onClick={() => {
          if (canOpen) onOpen();
        }}
      >
        <span className="title">{name}</span>
        <span className="details">
          <time dateTime={new Date(updated).toISOString()}>{lastUse(updated)}</time>
          {state && <span className={`state ${status}`}>{state}</span>}
        </span>
      </button>
      <button
        type="button"
        className="secondary delete"
        aria-label={`Delete "${name}"`}
        onClick={onDelete}
      >
        Delete
      </button>
    </li>
  );
}

/** The time if it was today, otherwise the day. */
export function lastUse(updated: number): string {
  const date = new Date(updated);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(year && { year }) });
}
