import type { HistoryItem, SessionMode } from '@sidepiper/protocol';
import { useEffect, useSyncExternalStore } from 'react';
import * as z from 'zod';
import { plainText } from './chat/readMarkdown';
import { resetWords } from './chat/resetWords';
import { visible } from '../src/text/visible';
import {
  ExtensionMessageSchema,
  type Changes,
  type DraftView,
  type EntriesChange,
  type PanelMessage,
  type PanelState,
  type PictureView,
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

/** What the extension has said about the conversations of one tab since the panel started. */
export interface TabSnapshot {
  /** Of the conversation the tab shows, or of the one before while the next one loads. */
  readonly entries: Entries | null;
  /** The newest last. Only the latest few are kept, because a screen reader only says what is added. */
  readonly announcements: readonly Announcement[];
  /** The unsent message of the open conversation, as the extension had it last. What is typed since is in the message box. */
  readonly draft: DraftView | null;
}

/** What the extension has said since the panel started. */
export interface PanelSnapshot {
  readonly state: PanelState | null;
  readonly chat: TabSnapshot;
  readonly code: TabSnapshot;
  /** The message box of the Agents tab, which has no conversation of its own. */
  readonly agents: Pick<TabSnapshot, 'draft'>;
}

const NOTHING_IN_TAB: TabSnapshot = { entries: null, announcements: [], draft: null };
const NOTHING_YET: PanelSnapshot = { state: null, chat: NOTHING_IN_TAB, code: NOTHING_IN_TAB, agents: { draft: null } };
const ANNOUNCEMENTS_KEPT = 5;
let lastAnnouncement = 0;

let snapshot = NOTHING_YET;
const listeners = new Set<() => void>();

/** A picture of a sent message. */
export type PictureState = { readonly status: 'loading' } | { readonly status: 'failed' } | ({ readonly status: 'shown' } & PictureView);

const LOADING: PictureState = { status: 'loading' };
const FAILED: PictureState = { status: 'failed' };

/** By ID. Kept apart from the snapshot, so that a picture arriving only draws the message it belongs to. */
const pictures = new Map<string, PictureState>();

function receive({ data }: MessageEvent<unknown>): void {
  const message = ExtensionMessageSchema.safeParse(data);
  if (!message.success) return;
  if (message.data.type === 'state') {
    const { state, changes } = message.data;
    snapshot = {
      state,
      chat: apply(snapshot.chat, changes.chat),
      code: apply(snapshot.code, changes.code),
      agents: changes.agents.draft ? { draft: changes.agents.draft } : snapshot.agents,
    };
  } else pictures.set(message.data.id, message.data.picture ? { status: 'shown', ...message.data.picture } : FAILED);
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
    pictures.clear();
  };
}

/** Asks the extension for the picture the first time it is needed. Only a part of the panel that uses usePanel may use this. */
export function usePicture(mode: SessionMode, conversationId: string, id: string): PictureState {
  const picture = useSyncExternalStore(subscribe, () => pictures.get(id) ?? LOADING);
  useEffect(() => {
    if (pictures.has(id)) return;
    pictures.set(id, LOADING);
    tell({ type: 'loadPicture', mode, conversationId, id });
  }, [mode, conversationId, id]);
  return picture;
}

export function usePanel(): PanelSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}

function apply(current: TabSnapshot, { entries, draft }: Changes): TabSnapshot {
  const withDraft = draft ? { ...current, draft } : current;
  return entries ? withEntries(withDraft, entries) : withDraft;
}

function withEntries(current: TabSnapshot, { conversationId, from, entries }: EntriesChange): TabSnapshot {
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
    if (!isSilent(items[first])) spokenCount += 1;
  }
  return items.slice(first).flatMap(spoken);
}

/** What the user wrote is not read back to them. Steps are many, and Claude's own words tell what came of them. */
function isSilent(item: HistoryItem | undefined): boolean {
  return item?.kind === 'user' || item?.kind === 'step';
}

function spoken(item: HistoryItem): Announcement[] {
  const announce = (words: string) => [{ id: ++lastAnnouncement, text: words }];
  switch (item.kind) {
    case 'user':
    case 'step':
      return [];
    case 'assistant':
      return announce(`Claude: ${plainText(item.text)}`);
    case 'note':
      return announce(`Note: ${visible(item.text)}`);
    case 'error':
      // Claude Code's own words only under Details, as on the screen.
      return announce(`Problem: ${visible(item.text)}${item.resetsAt === undefined ? '' : ` ${resetWords(item.resetsAt)}`}`);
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
