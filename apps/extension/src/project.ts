import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { ProjectId } from '@sidepiper/protocol';
import * as vscode from 'vscode';
import * as z from 'zod';

export interface Project {
  /** Belongs to this window's workspace on this computer, so a tool call for another window never ends up here. */
  readonly id: ProjectId;
  /** Of the first folder, if several are open. Null if there is none. */
  readonly name: string | null;
}

const COMPUTER_ID = 'sidepiper.computerId';
const ComputerIdSchema = z.uuid();

/** Windows see each other's changes after a second at most. Measured with up to 330 milliseconds between their starts. */
const CHANGES_ARRIVE_MS = 2_000;

/**
 * Takes 2 seconds the very first time on a computer, and no time after that. VS Code starts the extension again when the
 * first folder changes, so the result stays true.
 */
export async function openProject({ globalState, storageUri }: vscode.ExtensionContext): Promise<Project> {
  // VS Code never opens a workspace twice. The same folder in a duplicated window is another workspace, with other storage.
  const workspace = storageUri?.toString() ?? 'no folder';
  const id = createHash('sha256')
    .update(`${await loadComputerId(globalState)}\n${workspace}`)
    .digest('hex')
    .slice(0, 32);
  return { id, name: vscode.workspace.workspaceFolders?.[0]?.name ?? null };
}

/** VS Code's own machine ID won't do: without telemetry it is the same on every computer. */
async function loadComputerId(globalState: vscode.Memento): Promise<string> {
  const known = ComputerIdSchema.safeParse(globalState.get(COMPUTER_ID));
  if (known.success) return known.data;

  const created = randomUUID();
  await globalState.update(COMPUTER_ID, created);
  // Installing SidePiper starts it in every open window at once, and each one writes an ID. The last one counts for all.
  await pause(CHANGES_ARRIVE_MS);
  return ComputerIdSchema.catch(created).parse(globalState.get(COMPUTER_ID));
}
