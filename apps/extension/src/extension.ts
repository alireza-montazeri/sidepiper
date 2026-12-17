import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('sidepiper.panel', { resolveWebviewView: showEmptyPanel }),
  );
}

function showEmptyPanel(view: vscode.WebviewView): void {
  // Left out, localResourceRoots would let the panel read the open project.
  view.webview.options = { enableScripts: false, localResourceRoots: [] };
  view.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'">
<title>SidePiper</title>
</head>
<body>
<p>SidePiper isn't connected to a server yet.</p>
</body>
</html>`;
}
