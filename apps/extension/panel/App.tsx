import { ConnectScreen } from './connect/ConnectScreen';
import { usePanel } from './host';
import { ConnectionNotice } from './status/ConnectionNotice';
import { StatusHeader } from './status/StatusHeader';
import { Tabs } from './tabs/Tabs';

/** Draws what the extension says. Whatever has to survive hiding the panel is kept by the extension. */
export function App() {
  const { state } = usePanel();
  if (!state) return <p className="starting">Starting…</p>;

  const { connection, connectForm, projectName } = state;
  return (
    <>
      <StatusHeader connection={connection} projectName={projectName} />
      {connectForm ? (
        <main className="scrolls">
          <ConnectScreen form={connectForm} />
        </main>
      ) : (
        <main>
          <ConnectionNotice connection={connection} />
          {/* While the connection is lost, the conversation so far stays readable. */}
          {connection.status !== 'notConnected' && <Tabs />}
        </main>
      )}
    </>
  );
}
