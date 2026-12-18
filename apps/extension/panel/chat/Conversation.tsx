import { useDeferredValue } from 'react';
import type { PanelState } from '../../src/panel/messages';
import { tell, usePanel, type PanelSnapshot } from '../host';
import { ProblemText } from '../shared/ProblemText';
import { Composer } from './Composer';
import { Entry } from './Entry';
import { useFollowing } from './following';
import { Markdown } from './Markdown';

/**
 * The Chat tab: one conversation. Everything in it comes from the extension, which keeps it while the panel is hidden.
 *
 * @param isShown False while another tab is in front. Chat stays drawn then, but can't be measured or scrolled.
 */
export function Conversation({ isShown = true }: { readonly isShown?: boolean }) {
  const { state, entries, announcements } = usePanel();
  return state && <Chat state={state} entries={entries} announcements={announcements} isShown={isShown} />;
}

interface ChatProps extends Omit<PanelSnapshot, 'state'> {
  readonly state: PanelState;
  readonly isShown: boolean;
}

function Chat({ state: { chat, connection }, entries, announcements, isShown }: ChatProps) {
  const { conversation, notice } = chat;
  const items = conversation && entries?.conversationId === conversation.id ? entries.items : null;
  // Words can arrive faster than the screen is drawn. Then React may skip the text in between.
  const partial = useDeferredValue(items ? (conversation?.partial ?? '') : '');
  // A reply can take minutes to start, and the user must see that something is happening.
  const isThinking = items !== null && conversation?.status === 'working' && partial === '';
  const { scroller, isBehind, onScroll, follow } = useFollowing(
    items && conversation ? conversation.id : null,
    `${items?.length}:${partial.length}:${isThinking}`,
    isShown,
  );

  return (
    <div className="conversation">
      {conversation && (
        <div className="chat-tools">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              tell({ type: 'newConversation' });
            }}
          >
            New conversation
          </button>
        </div>
      )}
      {notice && (
        <div className="chat-notice">
          <ProblemText problem={notice} />
        </div>
      )}
      <div className="entries-frame">
        {/* Focusable, so that the keyboard can scroll it. */}
        <div className="entries" role="region" aria-label="Conversation" tabIndex={0} ref={scroller} onScroll={onScroll}>
          {!conversation ? (
            <Welcome />
          ) : items ? (
            items.map((item, index) => <Entry key={index} item={item} id={`entry-${index}`} />)
          ) : (
            <p className="loading">Loading the conversation…</p>
          )}
          {partial && <Writing text={partial} />}
          {isThinking && <p className="thinking">Claude is working…</p>}
        </div>
        {isBehind && (
          <button
            type="button"
            className="to-newest"
            onClick={() => {
              follow();
              // The button is gone now, and the keyboard focus would be nowhere.
              scroller.current?.focus({ preventScroll: true });
            }}
          >
            Go to newest
          </button>
        )}
      </div>
      {/* Finished entries only, said once. The text being written would be read out word by word. */}
      <div className="visually-hidden" role="log" aria-label="New messages">
        {announcements.map(({ id, text }) => (
          <p key={id}>{text}</p>
        ))}
      </div>
      <Composer chat={chat} isConnected={connection.status === 'connected'} onSend={follow} />
    </div>
  );
}

/** The reply that Claude is writing right now. */
function Writing({ text }: { readonly text: string }) {
  return (
    <article className="entry assistant" aria-labelledby="entry-writing" aria-busy="true">
      <p id="entry-writing" className="speaker">
        Claude
      </p>
      <div className="text">
        <Markdown text={text} />
      </div>
    </article>
  );
}

function Welcome() {
  return (
    <div className="welcome">
      <h2>Ask Claude anything</h2>
      <p>Claude can search the web. In Chat, it doesn't see the files of your project.</p>
      <p>Enter sends your message. Shift+Enter starts a new line.</p>
    </div>
  );
}
