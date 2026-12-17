import * as vscode from 'vscode';
import { ConnectionControl } from './connectionControl';
import type { PanelState } from './panel/messages';
import { PanelView, type UserMessage } from './panel/panelView';
import { openProject } from './project';

/** Returns at once. VS Code waits for this while it starts, so nothing slow may hold it up. */
export function activate(context: vscode.ExtensionContext): void {
  let running: Running | null = null;
  const panel = new PanelView({
    extensionUri: context.extensionUri,
    currentState: () => running?.state() ?? null,
    onMessage: (message) => running?.onMessage(message),
  });
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('sidepiper.panel', panel));

  void start(context, panel).then((started) => {
    running = started;
    panel.update();
  });
}

/** SidePiper, once everything it keeps between starts has been read. */
interface Running {
  readonly state: () => PanelState;
  readonly onMessage: (message: UserMessage) => void;
}

async function start(context: vscode.ExtensionContext, panel: PanelView): Promise<Running> {
  const project = await openProject(context);
  const control = new ConnectionControl({
    project: project.id,
    onChange: () => {
      panel.update();
    },
  });
  context.subscriptions.push(
    new vscode.Disposable(() => {
      control.close();
    }),
  );

  return {
    state: () => ({ projectName: project.name, ...control.view }),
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
