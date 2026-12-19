import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { ExtensionMessage } from './messages';

export interface PanelViewOptions {
  readonly extensionUri: vscode.Uri;
  /** Unchecked: whatever the panel sent. */
  readonly onMessage: (message: unknown) => void;
}

/** The side panel as VS Code sees it. */
export class PanelView implements vscode.WebviewViewProvider {
  readonly #options: PanelViewOptions;
  #webview: vscode.Webview | undefined;

  constructor(options: PanelViewOptions) {
    this.#options = options;
  }

  resolveWebviewView({ webview, onDidDispose }: vscode.WebviewView): void {
    this.#webview = webview;
    onDidDispose(() => {
      if (this.#webview === webview) this.#webview = undefined;
    });
    webview.onDidReceiveMessage((message: unknown) => {
      this.#options.onMessage(message);
    });

    const folder = vscode.Uri.joinPath(this.#options.extensionUri, 'dist', 'panel');
    // Left out, localResourceRoots would let the panel read the open project.
    webview.options = { enableScripts: true, localResourceRoots: [folder] };
    webview.html = page(webview, folder);
  }

  /** Lost while the panel is hidden. It asks for everything when it is shown again. */
  post(message: ExtensionMessage): void {
    void this.#webview?.postMessage(message);
  }
}

function page(webview: vscode.Webview, folder: vscode.Uri): string {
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
<div id="panel"></div>
<script nonce="${nonce}" src="${address('panel.js')}"></script>
</body>
</html>`;
}
