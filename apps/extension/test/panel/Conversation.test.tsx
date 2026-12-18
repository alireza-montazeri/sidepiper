// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import type { HistoryItem } from '@sidepiper/protocol';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

/** Each entry as the user sees it: who or what it is, and its text. */
function shownEntries(): { label: string; text: string }[] {
  return screen.queryAllByRole('article').map((entry) => {
    const labelledBy = entry.getAttribute('aria-labelledby');
    const label = entry.getAttribute('aria-label') ?? (labelledBy && document.getElementById(labelledBy)?.textContent) ?? '';
    const text = [...entry.childNodes]
      .filter((node) => !(node instanceof Element && node.id === labelledBy))
      .map((node) => node.textContent)
      .join('');
    return { label, text };
  });
}

const EVERY_KIND: HistoryItem[] = [
  { kind: 'user', text: 'Hello,\nwho are you?' },
  { kind: 'assistant', text: "I'm Claude." },
  { kind: 'note', text: 'Stopped.' },
  { kind: 'error', text: 'Claude stopped unexpectedly. Send your message again.' },
];

test('a saved conversation shows what the user wrote, what Claude replied, notes and errors', async () => {
  const server = await startScriptedServer();
  const conversation = server.conversation(EVERY_KIND);
  await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);

  await server.answerLoad(conversation);

  await until(() => shownEntries().length === 4);
  expect(shownEntries()).toEqual([
    { label: 'You', text: 'Hello,\nwho are you?' },
    { label: 'Claude', text: "I'm Claude." },
    { label: 'Note', text: 'Stopped.' },
    { label: 'Problem', text: 'Claude stopped unexpectedly. Send your message again.' },
  ]);
});

test('without a conversation, the Chat tab says what to do', async () => {
  const server = await startScriptedServer();
  await openSidePiper(server);
  render(<Conversation />);

  await until(() => screen.queryByText(/Ask Claude anything/) !== null);
  expect(shownEntries()).toEqual([]);
  expect(fakeVsCode.told.filter(({ type }) => type !== 'ready')).toEqual([]);
});
