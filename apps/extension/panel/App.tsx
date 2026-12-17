import { useEffect, useState } from 'react';
import type { PanelState } from '../src/panel/messages';
import { ConnectScreen } from './connect/ConnectScreen';
import { listen } from './host';
import { ConnectionNotice } from './status/ConnectionNotice';
import { StatusHeader } from './status/StatusHeader';

/** Draws what the extension says. Whatever has to survive hiding the panel is kept by the extension. */
export function App() {
  const [state, setState] = useState<PanelState | null>(null);
  useEffect(
    () =>
      listen((message) => {
        setState(message.state);
      }),
    [],
  );

  if (!state) return <p className="starting">Starting…</p>;
  return (
    <>
      <StatusHeader connection={state.connection} projectName={state.projectName} />
      <main>{state.connectForm ? <ConnectScreen form={state.connectForm} /> : <ConnectionNotice connection={state.connection} />}</main>
    </>
  );
}
