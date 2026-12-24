import type { ConnectionView } from '../../src/panel/messages';
import { Warning } from '../shared/Warning';

/** Once the notice about it is put away, so that it can still be found. */
const BILLED: Record<'apiKey' | 'other', string> = { apiKey: 'API key', other: 'Other account' };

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
  const claude = connection.status === 'connected' ? connection.claude : null;
  const billed = claude?.state === 'signedIn' && claude.billing !== 'subscription' && claude.isBillingSeen ? BILLED[claude.billing] : null;
  return (
    <header className="status">
      <ConnectionLabel connection={connection} />
      <dl>
        {server && <Detail name="Server" value={server.name} />}
        <Detail name="Project" value={projectName ?? 'No folder open'} />
        {billed && <Detail name="Billing" value={billed} />}
      </dl>
      {server?.warnUnencrypted && (
        <Warning>
          <p>Not encrypted. Others on this network could read what you send. An https:// address prevents that.</p>
        </Warning>
      )}
    </header>
  );
}

/** Whether SidePiper is connected, in words and as a dot. */
export function ConnectionLabel({ connection }: Pick<StatusHeaderProps, 'connection'>) {
  return (
    <p role="status" className={`state ${connection.status}`}>
      {LABELS[connection.status]}
    </p>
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
