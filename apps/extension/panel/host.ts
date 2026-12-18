import type { HistoryItem } from '@sidepiper/protocol';
import { useSyncExternalStore } from 'react';
import * as z from 'zod';
import { plainText } from './chat/readMarkdown';
import {
  ExtensionMessageSchema,
  type DraftView,
  type EntriesChange,
  type ExtensionMessage,
  type PanelMessage,
  type PanelState,
} from '../src/panel/messages';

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

/** Something for a screen reader to say once. */
export interface Announcement {
  readonly id: number;
  readonly text: string;
}

/** What the extension has said since the panel started. */
export interface PanelSnapshot {
  readonly state: PanelState | null;
  /** Of the conversation the Chat tab shows, or of the one before while the next one loads. */
  readonly entries: Entries | null;
  /** The newest last. Only the latest few are kept, because a screen reader only says what is added. */
  readonly announcements: readonly Announcement[];
  /** The unsent message of the open conversation, as the extension had it last. What is typed since is in the message box. */
  readonly draft: DraftView | null;
}

const NOTHING_YET: PanelSnapshot = { state: null, entries: null, announcements: [], draft: null };
const ANNOUNCEMENTS_KEPT = 5;
let lastAnnouncement = 0;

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
  const withState = { ...current, state: message.state, draft: message.draft ?? current.draft };
  return message.entries ? withEntries(withState, message.entries) : withState;
}

function withEntries(current: PanelSnapshot, { conversationId, from, entries }: EntriesChange): PanelSnapshot {
  const known = current.entries?.conversationId === conversationId ? current.entries.items : null;
  // What was there when the conversation opened, or when the panel was drawn again, is old.
  if (!known) return from === 0 ? { ...current, entries: { conversationId, items: entries } } : current;
  if (from > known.length) return current;
  const items = [...known.slice(0, from), ...entries];
  const added = newestSpoken(items, known.length);
  return {
    ...current,
    entries: { conversationId, items },
    announcements: added.length === 0 ? current.announcements : [...current.announcements, ...added].slice(-ANNOUNCEMENTS_KEPT),
  };
}

/**
 * Only the newest announcements are kept, so only they are made. Each reply is read as Markdown for it, and after a
 * reconnect hundreds can arrive at once.
 */
function newestSpoken(items: readonly HistoryItem[], from: number): Announcement[] {
  let first = items.length;
  for (let spokenCount = 0; first > from && spokenCount < ANNOUNCEMENTS_KEPT; ) {
    first -= 1;
    if (items[first]?.kind !== 'user') spokenCount += 1;
  }
  return items.slice(first).flatMap(spoken);
}

/** What the user wrote is not read back to them. */
function spoken({ kind, text }: HistoryItem): Announcement[] {
  const announce = (words: string) => [{ id: ++lastAnnouncement, text: words }];
  switch (kind) {
    case 'user':
      return [];
    case 'assistant':
      return announce(`Claude: ${plainText(text)}`);
    case 'note':
      return announce(`Note: ${text}`);
    case 'error':
      return announce(`Problem: ${text}`);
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
