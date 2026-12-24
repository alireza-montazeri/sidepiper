import { usePanel } from './host';
import { ConnectFirst } from './status/ConnectFirst';
import { ConnectionLabel } from './status/StatusHeader';
import { StatusNotice } from './status/StatusNotice';
import { Tabs } from './tabs/Tabs';

/** On the right, beside other chats: Chat, Code and Agents. Draws what the extension says, which keeps what must survive hiding it. */
export function ChatPanel() {
  const { state } = usePanel();
  if (!state) return <p className="starting">Starting…</p>;

  const { connection, connectForm } = state;
  return (
    <>
      {/* Connected is how it should be, so only a screen reader is told. */}
      <div className={connection.status === 'connected' ? 'visually-hidden' : 'status-line'}>
        <ConnectionLabel connection={connection} />
      </div>
      <main>
        <StatusNotice connection={connection} />
        {/* While the connection is lost, the conversation so far stays readable. */}
        {connection.status === 'notConnected' ? <ConnectFirst problem={connectForm?.problem ?? null} /> : <Tabs />}
      </main>
    </>
  );
}
