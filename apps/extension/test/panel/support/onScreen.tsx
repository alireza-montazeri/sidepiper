import { render, screen } from '@testing-library/react';
import type { HistoryItem, SessionHistory } from '@sidepiper/protocol';
import { vi } from 'vitest';
import { settle, until } from '../../../../../test/support/clock';
import { Conversation } from '../../../panel/chat/Conversation';
import { openSidePiper } from './openSidePiper';
import { startScriptedServer, type ScriptedConversation, type ScriptedServer } from './scriptedServer';

export interface ShownEntry {
  /** Who or what it is. */
  readonly label: string;
  readonly text: string;
}

const LABELS = { user: 'You', assistant: 'Claude', note: 'Note', error: 'Problem' } as const;

/** Each entry as the user sees it, the reply that Claude is writing included. */
export function shownEntries(): ShownEntry[] {
  return screen.queryAllByRole('article').map((entry) => {
    const labelledBy = entry.getAttribute('aria-labelledby');
    const label = entry.getAttribute('aria-label') ?? (labelledBy && document.getElementById(labelledBy)?.textContent) ?? '';
    // What it says, without the names of its buttons.
    const text = [...entry.cloneNode(true).childNodes]
      .filter((node) => !(node instanceof Element && node.id === labelledBy))
      .map((node) => {
        if (node instanceof Element) for (const button of node.querySelectorAll('button')) button.remove();
        return node instanceof HTMLButtonElement ? '' : node.textContent;
      })
      .join('');
    return { label, text };
  });
}

/** What the server has: its history, and the text that Claude is writing. */
export function serverShows({ history, partial }: Pick<SessionHistory, 'history' | 'partial'>): ShownEntry[] {
  const writing = partial === '' ? [] : [{ kind: 'assistant', text: partial } as const];
  return [...history, ...writing].flatMap((item) => (item.kind === 'step' ? [] : [{ label: LABELS[item.kind], text: item.text }]));
}

/** Waits until the panel shows exactly what the server has. */
export async function untilSame(conversation: ScriptedConversation): Promise<void> {
  const expected = JSON.stringify(serverShows(conversation.contents()));
  await until(() => JSON.stringify(shownEntries()) === expected);
}

/** Ends the event stream, and waits until the extension has opened a new one. The clock must be under control. */
export async function reconnect(server: ScriptedServer): Promise<void> {
  server.dropStreams();
  await until(() => server.streams === 0);
  while (server.streams === 0) {
    await vi.advanceTimersByTimeAsync(500);
    await settle();
  }
}

/** A conversation that the panel opens by itself, because it was the last one used. Returns once it is shown. */
export async function openRemembered(history: readonly HistoryItem[] = [{ kind: 'user', text: 'Count to five' }]) {
  const server = await startScriptedServer();
  const conversation = server.conversation(history);
  const running = await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  return { server, conversation, running };
}
