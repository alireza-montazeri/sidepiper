import { useId, useLayoutEffect, useRef } from 'react';
import type { AppView } from '../../src/panel/messages';
import { visible } from '../../src/text/visible';
import { tell } from '../host';

/** Whatever the app printed or what its address says, the words here are SidePiper's. */
function statusOf({ status, address, code }: AppView): string {
  switch (status) {
    case 'starting':
      return address === null ? 'Starting…' : `Running at ${address}`;
    case 'running':
      return address === null ? "Running, but it hasn't opened a port" : `Running at ${address}`;
    case 'stopping':
      return 'Stopping…';
    case 'stopped':
      return 'Stopped';
    case 'ended':
      return code === 0 ? 'Ended by itself' : `Ended by itself, with exit code ${String(code)}`;
  }
}

/** Lines and tabs stay as they are. Anything else that wouldn't show, or turns the text around, shows as a code. */
function readable(output: string): string {
  return output
    .split(/([\t\n])/)
    .map((part) => (part === '\t' || part === '\n' ? part : visible(part)))
    .join('');
}

/** Only an address on this computer, as the extension builds it. It checks again before it opens one. */
function isLocal(address: string | null): address is string {
  const url = address === null ? null : URL.parse(address);
  return url?.protocol === 'http:' && url.hostname === 'localhost';
}

interface AppCardProps {
  readonly app: AppView;
  /** It goes, or its buttons do, while the keyboard is on them. */
  readonly onGone: () => void;
}

/** Something that Claude started, which keeps running until someone stops it. */
export function AppCard({ app, onGone }: AppCardProps) {
  const { id, command, status, address, output } = app;
  const statusId = useId();
  const isRunning = status === 'starting' || status === 'running';
  const buttons = useRef<HTMLDivElement>(null);

  // Before the buttons change, because afterwards nobody can tell where the keyboard was.
  useLayoutEffect(() => {
    const shown = buttons.current;
    return () => {
      if (shown?.contains(document.activeElement) === true) onGone();
    };
    // Only when the buttons change. The function may be another one each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRunning]);

  return (
    <section className="app" aria-label={`App ${visible(command)}`} aria-describedby={statusId}>
      <p id={statusId} className="app-status" role="status">
        {statusOf(app)}
      </p>
      <pre className="command">
        <code>
          <bdo dir="ltr">{visible(command)}</bdo>
        </code>
      </pre>
      {output !== null && output !== '' && (
        <pre className="app-output" aria-label="What it printed last">
          {readable(output)}
        </pre>
      )}
      <div className="app-actions" ref={buttons}>
        {isRunning && isLocal(address) && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              tell({ type: 'openApp', id });
            }}
          >
            Open
          </button>
        )}
        {isRunning && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              tell({ type: 'stopApp', id });
            }}
          >
            Stop
          </button>
        )}
        {(status === 'stopped' || status === 'ended') && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              tell({ type: 'removeApp', id });
            }}
          >
            Remove
          </button>
        )}
      </div>
    </section>
  );
}
