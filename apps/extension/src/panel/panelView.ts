import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { ExtensionMessage } from './messages';

export interface PanelViewOptions {
  readonly extensionUri: vscode.Uri;
  readonly shows: 'chat' | 'connection';
  /** Unchecked: whatever the panel sent. */
  readonly onMessage: (message: unknown) => void;
  /** The panel is hidden or gone, and shows nothing. */
  readonly onHidden?: () => void;
}

/** One of SidePiper's two views, as VS Code sees it. */
export class PanelView implements vscode.WebviewViewProvider {
  readonly #options: PanelViewOptions;
  #webview: vscode.Webview | undefined;
  #view: vscode.WebviewView | undefined;
  #waiting = 0;

  constructor(options: PanelViewOptions) {
    this.#options = options;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    const { webview, onDidDispose, onDidChangeVisibility } = view;
    this.#webview = webview;
    this.#view = view;
    this.setWaiting(this.#waiting);
    onDidDispose(() => {
      if (this.#webview === webview) this.#webview = undefined;
      if (this.#view === view) this.#view = undefined;
      this.#options.onHidden?.();
    });
    onDidChangeVisibility(() => {
      if (!view.visible) this.#options.onHidden?.();
    });
    webview.onDidReceiveMessage((message: unknown) => {
      this.#options.onMessage(message);
    });

    const folder = vscode.Uri.joinPath(this.#options.extensionUri, 'dist', 'panel');
    // Left out, localResourceRoots would let the panel read the open project.
    webview.options = { enableScripts: true, localResourceRoots: [folder] };
    webview.html = page(webview, folder, this.#options.shows);
  }

  /**
   * The number on SidePiper's icon, which stays until each question is answered (D-87). VS Code can show it only once the
   * panel has been opened since it started.
   */
  setWaiting(count: number): void {
    this.#waiting = count;
    if (!this.#view) return;
    this.#view.badge = count === 0 ? undefined : { value: count, tooltip: count === 1 ? 'Claude is waiting for your answer' : `${String(count)} questions wait for your answer` };
  }

  /** Lost while the panel is hidden. It asks for everything when it is shown again. */
  post(message: ExtensionMessage): void {
    void this.#webview?.postMessage(message);
  }
}

function page(webview: vscode.Webview, folder: vscode.Uri, shows: PanelViewOptions['shows']): string {
  const address = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(folder, file)).toString();
  const nonce = randomBytes(16).toString('base64');
  const policy = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `style-src ${webview.cspSource}`,
    // Only pictures the panel makes itself from what the extension handed it, never one from an address.
    "img-src data:",
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${address('panel.css')}">
<title>SidePiper</title>
</head>
<body>
<div id="panel" data-view="${shows}"></div>
<script nonce="${nonce}" src="${address('panel.js')}"></script>
</body>
</html>`;
}
