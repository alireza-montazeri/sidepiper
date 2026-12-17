import { ExtensionMessageSchema, type ExtensionMessage, type PanelMessage } from '../src/panel/messages';

interface VsCodeApi {
  postMessage(message: PanelMessage): void;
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
