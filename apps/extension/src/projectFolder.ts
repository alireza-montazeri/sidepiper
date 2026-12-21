import { realpathSync } from 'node:fs';
import * as vscode from 'vscode';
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

/** @param file Its real path, while VS Code knows a file by the path it was opened with. */
export function hasUnsavedChanges(file: string): boolean {
  return vscode.workspace.textDocuments.some(({ isDirty, uri }) => isDirty && uri.scheme === 'file' && realPathOf(uri.fsPath) === file);
}

function realPathOf(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    // Deleted while it was open.
    return null;
  }
}
