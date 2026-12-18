import type { HistoryItem } from '@sidepiper/protocol';
import { useSyncExternalStore } from 'react';
import * as z from 'zod';
import { ExtensionMessageSchema, type ExtensionMessage, type PanelMessage, type PanelState } from '../src/panel/messages';

/** All that a panel can reach of VS Code. */
interface VsCodeApi {
  postMessage(message: PanelMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

// VS Code hands this out only once each time the panel starts.
const vscode = acquireVsCodeApi();

export function tell(message: PanelMessage): void {
  vscode.postMessage(message);
}

/** The finished entries of one conversation. */
export interface Entries {
  readonly conversationId: string;
  readonly items: readonly HistoryItem[];
}

/** What the extension has said since the panel started. */
export interface PanelSnapshot {
  readonly state: PanelState | null;
  /** Of the conversation the Chat tab shows, or of the one before while the next one loads. */
  readonly entries: Entries | null;
}

const NOTHING_YET: PanelSnapshot = { state: null, entries: null };

let snapshot = NOTHING_YET;
const listeners = new Set<() => void>();

function receive({ data }: MessageEvent<unknown>): void {
  const message = ExtensionMessageSchema.safeParse(data);
  if (!message.success) return;
  snapshot = apply(snapshot, message.data);
  for (const listener of listeners) listener();
}

/**
 * The first part of the panel to need the extension asks it for everything. When the last one is gone, so is all it
 * said, as when VS Code throws the panel away.
 */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener('message', receive);
    tell({ type: 'ready' });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener('message', receive);
    snapshot = NOTHING_YET;
  };
}

export function usePanel(): PanelSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}

function apply(current: PanelSnapshot, message: ExtensionMessage): PanelSnapshot {
  switch (message.type) {
    case 'state':
      return { ...current, state: message.state };
    case 'entries': {
      const { conversationId, from, entries } = message;
      const known = current.entries?.conversationId === conversationId ? current.entries.items : null;
      if (!known) return from === 0 ? { ...current, entries: { conversationId, items: entries } } : current;
      if (from > known.length) return current;
      return { ...current, entries: { conversationId, items: [...known.slice(0, from), ...entries] } };
    }
  }
}

const DraftsSchema = z.record(z.string(), z.unknown()).catch({});

/** Keeps something unfinished while the panel is hidden. VS Code writes it to a file, so it must never be a secret. */
export function saveDraft(name: string, draft: unknown): void {
  vscode.setState({ ...DraftsSchema.parse(vscode.getState()), [name]: draft });
}

/** Check the result before using it. */
export function loadDraft(name: string): unknown {
  return DraftsSchema.parse(vscode.getState())[name];
}
