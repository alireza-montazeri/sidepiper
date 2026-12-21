import type * as vscode from 'vscode';
import * as z from 'zod';
import type { ConversationMemory, LastConversation } from './chat/chatControl';
import type { Kept } from './chat/drafts';

const LastConversationSchema = z.object({ server: z.string(), id: z.uuid() });

/** The conversation used last in this folder, in one tab. VS Code keeps it for the workspace, so each folder has its own. */
export class SavedConversation implements ConversationMemory {
  readonly #workspaceState: vscode.Memento;
  readonly #key: string;

  constructor({ workspaceState }: vscode.ExtensionContext, key: string) {
    this.#workspaceState = workspaceState;
    this.#key = key;
  }

  load(): LastConversation | null {
    return LastConversationSchema.safeParse(this.#workspaceState.get(this.#key)).data ?? null;
  }

  save(last: LastConversation | null): void {
    // Losing it only means that the conversation doesn't open by itself next time.
    this.#workspaceState.update(this.#key, last ?? undefined).then(undefined, () => undefined);
  }
}

/** Something VS Code keeps for every folder. It is written to a file unencrypted, so it must never be a secret. Check it after loading. */
export function savedGlobally<Value>({ globalState }: vscode.ExtensionContext, key: string, fallback: Value): Kept<Value> {
  return {
    load: () => globalState.get<Value>(key) ?? fallback,
    save(value) {
      globalState.update(key, value).then(undefined, () => undefined);
    },
  };
}

/** Something VS Code keeps for this folder. It is written to a file unencrypted, so it must never be a secret. Check it after loading. */
export function savedInWorkspace<Value>({ workspaceState }: vscode.ExtensionContext, key: string, fallback: Value): Kept<Value> {
  return {
    load: () => workspaceState.get<Value>(key) ?? fallback,
    save(value) {
      workspaceState.update(key, value).then(undefined, () => undefined);
    },
  };
}
