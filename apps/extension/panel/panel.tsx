import { createRoot } from 'react-dom/client';
import * as z from 'zod';
import { ChatPanel } from './ChatPanel';
import { ConnectionPanel } from './ConnectionPanel';
import { FaultBoundary } from './shared/FaultBoundary';

// Zod otherwise tries to build functions from text, which the panel's content policy forbids and reports.
z.config({ jitless: true });

const container = document.getElementById('panel');
if (container) {
  // React would otherwise write a fault that the boundary caught to the console, with words from the server in it.
  createRoot(container, { onCaughtError: () => undefined }).render(
    <FaultBoundary>
      {container.dataset.view === 'connection' ? <ConnectionPanel /> : <ChatPanel />}
    </FaultBoundary>,
  );
}
