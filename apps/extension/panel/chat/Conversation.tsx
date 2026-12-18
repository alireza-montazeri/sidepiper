import { useDeferredValue } from 'react';
import { tell, usePanel } from '../host';
import { ProblemText } from '../shared/ProblemText';
import { Composer } from './Composer';
import { Entry } from './Entry';
import { Markdown } from './Markdown';

/** The Chat tab: one conversation. Everything in it comes from the extension, which keeps it while the panel is hidden. */
export function Conversation() {
  const { state, entries } = usePanel();
  if (!state) return null;
  const { chat, connection } = state;
  const { conversation, notice } = chat;
  const items = conversation && entries?.conversationId === conversation.id ? entries.items : null;
  // A reply can take minutes to start, and the user must see that something is happening.
  const isThinking = items !== null && conversation?.status === 'working' && conversation.partial === '';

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
      <div className="entries">
        {!conversation ? (
          <Welcome />
        ) : items ? (
          items.map((item, index) => <Entry key={index} item={item} id={`entry-${index}`} />)
        ) : (
          <p className="loading">Loading the conversation…</p>
        )}
        {items && conversation?.partial && <Writing text={conversation.partial} />}
        {isThinking && <p className="thinking">Claude is working…</p>}
      </div>
      <Composer chat={chat} isConnected={connection.status === 'connected'} />
    </div>
  );
}

/** The reply that Claude is writing right now. */
function Writing({ text }: { readonly text: string }) {
  // Words can arrive faster than the screen is drawn. Then React may skip the text in between.
  const shown = useDeferredValue(text);
  return (
    <article className="entry assistant" aria-labelledby="entry-writing" aria-busy="true">
      <p id="entry-writing" className="speaker">
        Claude
      </p>
      <div className="text">
        <Markdown text={shown} />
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
