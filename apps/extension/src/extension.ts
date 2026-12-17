import * as vscode from 'vscode';
import { ConnectionControl } from './connectionControl';
import type { PanelState } from './panel/messages';
import { PanelView, type UserMessage } from './panel/panelView';
import { openProject } from './project';
import { SavedServer } from './savedServer';

/** Returns at once. VS Code waits for this while it starts, so nothing slow may hold it up. */
export function activate(context: vscode.ExtensionContext): void {
  let running: Running | null = null;
  const panel = new PanelView({
    extensionUri: context.extensionUri,
    currentState: () => running?.state() ?? null,
    onMessage: (message) => running?.onMessage(message),
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('sidepiper.panel', panel),
    vscode.commands.registerCommand('sidepiper.open', () => vscode.commands.executeCommand('sidepiper.panel.focus')),
    vscode.commands.registerCommand('sidepiper.disconnect', () => running?.disconnect()),
  );

  start(context, panel).then(
    (started) => {
      running = started;
      panel.update();
    },
    () => {
      void vscode.window.showErrorMessage('SidePiper couldn\'t start. Run "Developer: Reload Window" to try again.');
    },
  );
}

/** SidePiper, once everything it keeps between starts has been read. */
interface Running {
  readonly state: () => PanelState;
  readonly onMessage: (message: UserMessage) => void;
  readonly disconnect: () => Promise<void>;
}

async function start(context: vscode.ExtensionContext, panel: PanelView): Promise<Running> {
  const project = await openProject(context);
  const control = new ConnectionControl({
    project: project.id,
    store: new SavedServer(context),
    onChange: () => {
      void vscode.commands.executeCommand('setContext', 'sidepiper.hasServer', control.serverName !== null);
      panel.update();
    },
  });
  context.subscriptions.push(
    new vscode.Disposable(() => {
      control.close();
    }),
  );
  await control.followSaved();

  return {
    state: () => ({ projectName: project.name, ...control.view }),
    disconnect: () => disconnect(control),
    onMessage(message) {
      switch (message.type) {
        case 'connect':
          control.connect({ address: message.address, key: message.key });
          break;
        case 'cancelConnect':
          control.cancelConnect();
          break;
        case 'changeServer':
          control.changeServer();
          break;
        case 'tryAgain':
          control.tryAgain();
          break;
      }
    },
  };
}

/** Asks first, because the user may not have the key any more. */
async function disconnect(control: ConnectionControl): Promise<void> {
  if (control.serverName === null) return;
  const answer = await vscode.window.showWarningMessage(
    `Disconnect from ${control.serverName}?`,
    { modal: true, detail: 'SidePiper forgets the access key in every VS Code window. You will need it to connect again.' },
    'Disconnect',
  );
  if (answer !== 'Disconnect') return;
  try {
    await control.disconnect();
  } catch {
    void vscode.window.showErrorMessage("VS Code couldn't delete the saved access key, so SidePiper is still connected. Try Disconnect again.");
  }
}
