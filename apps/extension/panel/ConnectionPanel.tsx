import type { PanelMessage } from '../src/panel/messages';
import { ConnectScreen } from './connect/ConnectScreen';
import { tell, usePanel } from './host';
import { waitingTasks } from './shared/waitingTasks';
import { StatusHeader } from './status/StatusHeader';
import { StatusNotice } from './status/StatusNotice';

/** On the left: the server, how it is doing, and the settings. */
export function ConnectionPanel() {
  const { state } = usePanel();
  if (!state) return <p className="starting">Starting…</p>;

  const { connection, connectForm, projectName, agents } = state;
  return (
    <>
      <StatusHeader connection={connection} projectName={projectName} />
      <main className="scrolls">
        {connectForm ? (
          <ConnectScreen form={connectForm} />
        ) : (
          <>
            <StatusNotice connection={connection} offersServer={false} />
            {agents.needsYou > 0 && <p>{waitingTasks(agents.needsYou)}</p>}
            <ActionButton message={{ type: 'openChat' }} label="Open chat" isMain />
            <ActionButton message={{ type: 'changeServer' }} label="Change server" />
            <ActionButton message={{ type: 'disconnect' }} label="Disconnect" />
          </>
        )}
        <ActionButton message={{ type: 'openSettings' }} label="Settings" />
      </main>
    </>
  );
}

function ActionButton({ message, label, isMain = false }: { readonly message: PanelMessage; readonly label: string; readonly isMain?: boolean }) {
  return (
    <button
      type="button"
      className={isMain ? undefined : 'secondary'}
      onClick={() => {
        tell(message);
      }}
    >
      {label}
    </button>
  );
}
