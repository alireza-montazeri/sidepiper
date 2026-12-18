import { usePanel } from '../host';
import { Entry } from './Entry';

/** The Chat tab: one conversation. Everything in it comes from the extension, which keeps it while the panel is hidden. */
export function Conversation() {
  const { state, entries } = usePanel();
  const chat = state?.chat;
  if (!chat) return null;
  const { conversation } = chat;
  const items = conversation && entries?.conversationId === conversation.id ? entries.items : null;

  return (
    <div className="conversation">
      <div className="entries">
        {!conversation ? (
          <Welcome />
        ) : items ? (
          items.map((item, index) => <Entry key={index} item={item} id={`entry-${index}`} />)
        ) : (
          <p className="loading">Loading the conversation…</p>
        )}
      </div>
    </div>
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
