import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { PanelMessageSchema, type ExtensionMessage, type PanelMessage, type PanelState } from './messages';

export interface PanelViewOptions {
  readonly extensionUri: vscode.Uri;
  /** Null while SidePiper is still starting. */
  readonly currentState: () => PanelState | null;
  readonly onMessage: (message: UserMessage) => void;
}

/** What the user did. "ready" is answered here. */
export type UserMessage = Exclude<PanelMessage, { type: 'ready' }>;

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
      this.#receive(message);
    });

    const folder = vscode.Uri.joinPath(this.#options.extensionUri, 'dist', 'panel');
    // Left out, localResourceRoots would let the panel read the open project.
    webview.options = { enableScripts: true, localResourceRoots: [folder] };
    webview.html = page(webview, folder);
  }

  /** Does nothing while the panel is hidden. It asks for the state when it is shown again. */
  update(): void {
    const state = this.#options.currentState();
    if (state) this.#send({ type: 'state', state });
  }

  #receive(message: unknown): void {
    const { data } = PanelMessageSchema.safeParse(message);
    if (data?.type === 'ready') this.update();
    else if (data) this.#options.onMessage(data);
  }

  #send(message: ExtensionMessage): void {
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
