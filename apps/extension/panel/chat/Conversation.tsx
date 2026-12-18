import { usePanel } from '../host';
import { ProblemText } from '../shared/ProblemText';
import { Entry } from './Entry';

/** The Chat tab: one conversation. Everything in it comes from the extension, which keeps it while the panel is hidden. */
export function Conversation() {
  const { state, entries } = usePanel();
  const chat = state?.chat;
  if (!chat) return null;
  const { conversation, notice } = chat;
  const items = conversation && entries?.conversationId === conversation.id ? entries.items : null;

  return (
    <div className="conversation">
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
      </div>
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
      <div className="text">{text}</div>
    </article>
  );
}

function Welcome() {
  return (
    <div className="welcome">
      <h2>Ask Claude anything</h2>
      <p>Claude can search the web. In Chat, it doesn't see the files of your project.</p>
    </div>
  );
}
