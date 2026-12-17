import type { ConnectionView } from '../../src/panel/messages';
import { WarningIcon } from '../shared/icons';

const LABELS: Record<ConnectionView['status'], string> = {
  notConnected: 'Not connected',
  connecting: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  stopped: 'Not connected',
};

interface StatusHeaderProps {
  readonly connection: ConnectionView;
  readonly projectName: string | null;
}

export function StatusHeader({ connection, projectName }: StatusHeaderProps) {
  const server = 'server' in connection ? connection.server : null;
  return (
    <header className="status">
      <p role="status" className={`state ${connection.status}`}>
        {LABELS[connection.status]}
      </p>
      <dl>
        {server && <Detail name="Server" value={server.name} />}
        <Detail name="Project" value={projectName ?? 'No folder open'} />
      </dl>
      {server?.warnUnencrypted && (
        <div className="warning">
          <WarningIcon />
          <p>Not encrypted. Others on this network could read what you send. An https:// address prevents that.</p>
        </div>
      )}
    </header>
  );
}

function Detail({ name, value }: { readonly name: string; readonly value: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd title={value}>{value}</dd>
    </div>
  );
}
