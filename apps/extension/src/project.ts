import { createHash } from 'node:crypto';
import type { ProjectId } from '@sidepiper/protocol';
import * as vscode from 'vscode';

export interface Project {
  /** Belongs to this folder on this computer, so another window never carries out changes meant for it. */
  readonly id: ProjectId;
  /** Null if no folder is open. */
  readonly name: string | null;
}

/** VS Code starts the extension again when the first folder changes, so this stays true. */
export function openProject(): Project {
  const folder = vscode.workspace.workspaceFolders?.find(({ uri }) => uri.scheme === 'file');
  const id = createHash('sha256')
    .update(`${vscode.env.machineId}\n${folder?.uri.fsPath ?? ''}`)
    .digest('hex')
    .slice(0, 32);
  return { id, name: folder?.name ?? null };
}
