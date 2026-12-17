import { createRoot } from 'react-dom/client';
import * as z from 'zod';
import { App } from './App';

// Zod otherwise tries to build functions from text, which the panel's content policy forbids and reports.
z.config({ jitless: true });

const container = document.getElementById('panel');
if (container) createRoot(container).render(<App />);
