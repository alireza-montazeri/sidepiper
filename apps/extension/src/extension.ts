import * as vscode from 'vscode';
import { ConnectionControl } from './connectionControl';
import { PanelView, type UserMessage } from './panel/panelView';
import { openProject } from './project';

export function activate(context: vscode.ExtensionContext): void {
  const project = openProject();
  const control = new ConnectionControl({
    project: project.id,
    onChange: () => {
      panel.update();
    },
  });
  const panel = new PanelView({
    extensionUri: context.extensionUri,
    currentState: () => ({ projectName: project.name, ...control.view }),
    onMessage,
  });

  function onMessage(message: UserMessage): void {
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
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('sidepiper.panel', panel),
    new vscode.Disposable(() => {
      control.close();
    }),
  );
}
