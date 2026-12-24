import { realpathSync } from 'node:fs';
import * as vscode from 'vscode';
import { fileKey } from './workspace/projectFiles';
import type { ProjectFolder } from './workspace/toolCallControl';

/** As it is right now. Trust can come while SidePiper runs, and goes when another folder is added. */
export function projectFolder(): ProjectFolder {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return { status: 'noFolder' };
  if (folder.uri.scheme !== 'file' || vscode.env.remoteName !== undefined) return { status: 'notLocal' };
  return vscode.workspace.isTrusted ? { status: 'ready', path: folder.uri.fsPath } : { status: 'restricted' };
}

/** Calls back when projectFolder may say something else. */
export function onProjectFolderChange(listener: () => void): vscode.Disposable {
  return vscode.Disposable.from(vscode.workspace.onDidGrantWorkspaceTrust(listener), vscode.workspace.onDidChangeWorkspaceFolders(listener));
}

/**
 * Only what the user set for themselves counts. VS Code already ignores a project that sets it, because the setting
 * belongs to the whole application, and this makes sure of it.
 */
export function askBeforeEveryChange(): boolean {
  return vscode.workspace.getConfiguration('sidepiper').inspect('askBeforeEveryChange')?.globalValue === true;
}

/** For every window and folder, as in VS Code's settings. Fails if VS Code can't write the file with the user's settings. */
export async function setAskBeforeEveryChange(asks: boolean): Promise<void> {
  await vscode.workspace.getConfiguration('sidepiper').update('askBeforeEveryChange', asks, vscode.ConfigurationTarget.Global);
}

/** Calls back when askBeforeEveryChange may say something else. */
export function onAskBeforeEveryChange(listener: () => void): vscode.Disposable {
  return vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('sidepiper.askBeforeEveryChange')) listener();
  });
}

/**
 * Looks at the open tabs too, because a notebook, or a file in an editor from an extension, isn't in VS Code's list of
 * text documents.
 *
 * @param file Its real path, while VS Code knows a file by the path it was opened with.
 */
export function hasUnsavedChanges(file: string): boolean {
  const texts = vscode.workspace.textDocuments.filter(({ isDirty }) => isDirty).map(({ uri }) => uri);
  const notebooks = vscode.workspace.notebookDocuments.filter(({ isDirty }) => isDirty).map(({ uri }) => uri);
  const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter(({ isDirty }) => isDirty);
  return [...texts, ...notebooks, ...tabs.flatMap(urisOfTab)].some(({ scheme, fsPath }) => scheme === 'file' && fileKey(realPathOf(fsPath)) === fileKey(file));
}

/** The files in a tab. A before-and-after view has two, and each kind of editor names them in its own way. */
export function urisOfTab({ input }: vscode.Tab): vscode.Uri[] {
  if (typeof input !== 'object' || input === null) return [];
  return Object.values(input).filter((value) => value instanceof vscode.Uri);
}

function realPathOf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    // Deleted while it was open.
    return path;
  }
}
