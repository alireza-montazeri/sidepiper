import { useEffect, useState } from 'react';
import type { PanelState } from '../src/panel/messages';
import { listen } from './host';

/** Draws what the extension says, and keeps nothing of its own. */
export function App() {
  const [state, setState] = useState<PanelState | null>(null);
  useEffect(
    () =>
      listen((message) => {
        setState(message.state);
      }),
    [],
  );

  if (!state) return null;
  return <p>SidePiper isn&apos;t connected to a server yet. Project: {state.projectName ?? 'none'}</p>;
}
