import * as z from 'zod';
import { ExtensionMessageSchema, type ExtensionMessage, type PanelMessage } from '../src/panel/messages';

/** All that a panel can reach of VS Code. */
interface VsCodeApi {
  postMessage(message: PanelMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

// VS Code hands this out only once each time the panel starts.
const vscode = acquireVsCodeApi();

export function tell(message: PanelMessage): void {
  vscode.postMessage(message);
}

/** Passes on every message from the extension, and asks for the current state. Call the result to stop. */
export function listen(onMessage: (message: ExtensionMessage) => void): () => void {
  const receive = ({ data }: MessageEvent<unknown>) => {
    const message = ExtensionMessageSchema.safeParse(data);
    if (message.success) onMessage(message.data);
  };
  window.addEventListener('message', receive);
  tell({ type: 'ready' });
  return () => {
    window.removeEventListener('message', receive);
  };
}

const DraftsSchema = z.record(z.string(), z.unknown()).catch({});

/** Keeps something unfinished while the panel is hidden. VS Code writes it to a file, so it must never be a secret. */
export function saveDraft(name: string, draft: unknown): void {
  vscode.setState({ ...DraftsSchema.parse(vscode.getState()), [name]: draft });
}

/** Check the result before using it. */
export function loadDraft(name: string): unknown {
  return DraftsSchema.parse(vscode.getState())[name];
}
