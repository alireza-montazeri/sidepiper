import * as vscode from 'vscode';
import { PanelView } from './panel/panelView';
import { openProject } from './project';
import { SavedConversation } from './savedConversation';
import { SavedServer } from './savedServer';
import { SidePiper } from './sidePiper';

/** Returns at once. VS Code waits for this while it starts, so nothing slow may hold it up. */
export function activate(context: vscode.ExtensionContext): void {
  let running: SidePiper | null = null;
  const panel = new PanelView({
    extensionUri: context.extensionUri,
    // Until SidePiper has started, the panel shows that it is starting.
    onMessage: (message) => running?.receive(message),
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('sidepiper.panel', panel),
    vscode.commands.registerCommand('sidepiper.open', () => vscode.commands.executeCommand('sidepiper.panel.focus')),
    vscode.commands.registerCommand('sidepiper.disconnect', () => running && disconnect(running)),
  );

  start(context, panel).then(
    (started) => {
      running = started;
      started.showAll();
    },
    () => {
      void vscode.window.showErrorMessage('SidePiper couldn\'t start. Run "Developer: Reload Window" to try again.');
    },
  );
}

async function start(context: vscode.ExtensionContext, panel: PanelView): Promise<SidePiper> {
  const project = await openProject(context);
  const sidePiper = new SidePiper({
    project,
    servers: new SavedServer(context),
    conversations: new SavedConversation(context),
    post: (message) => {
      panel.post(message);
    },
    openLink: (url) => {
      // VS Code shows the whole address and asks before it opens anything.
      void vscode.env.openExternal(vscode.Uri.parse(url, true));
    },
    onServerChange: () => {
      void vscode.commands.executeCommand('setContext', 'sidepiper.hasServer', sidePiper.serverName !== null);
    },
  });
  context.subscriptions.push(
    new vscode.Disposable(() => {
      sidePiper.close();
    }),
  );
  await sidePiper.start();
  return sidePiper;
}

/** Asks first, because the user may not have the key any more. */
async function disconnect(sidePiper: SidePiper): Promise<void> {
  if (sidePiper.serverName === null) return;
  const answer = await vscode.window.showWarningMessage(
    `Disconnect from ${sidePiper.serverName}?`,
    { modal: true, detail: 'SidePiper forgets the access key in every VS Code window. You will need it to connect again.' },
    'Disconnect',
  );
  if (answer !== 'Disconnect') return;
  try {
    await sidePiper.disconnect();
  } catch {
    void vscode.window.showErrorMessage("VS Code couldn't delete the saved access key, so SidePiper is still connected. Try Disconnect again.");
  }
}
