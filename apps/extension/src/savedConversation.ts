import type * as vscode from 'vscode';
import * as z from 'zod';
import type { ConversationMemory, LastConversation } from './chat/chatControl';

const LAST_CONVERSATION = 'sidepiper.lastConversation';

const LastConversationSchema = z.object({ server: z.string(), id: z.uuid() });

/** The conversation used last in this folder. VS Code keeps it for the workspace, so each folder has its own. */
export class SavedConversation implements ConversationMemory {
  readonly #workspaceState: vscode.Memento;

  constructor({ workspaceState }: vscode.ExtensionContext) {
    this.#workspaceState = workspaceState;
  }

  load(): LastConversation | null {
    return LastConversationSchema.safeParse(this.#workspaceState.get(LAST_CONVERSATION)).data ?? null;
  }

  save(last: LastConversation | null): void {
    // Losing it only means that the conversation doesn't open by itself next time.
    this.#workspaceState.update(LAST_CONVERSATION, last ?? undefined).then(undefined, () => undefined);
  }
}
