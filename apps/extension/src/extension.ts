import * as vscode from 'vscode';
import { PanelView } from './panel/panelView';
import { openProject } from './project';

export function activate(context: vscode.ExtensionContext): void {
  const project = openProject();
  const panel = new PanelView({
    extensionUri: context.extensionUri,
    currentState: () => ({ projectName: project.name }),
  });
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('sidepiper.panel', panel));
}
