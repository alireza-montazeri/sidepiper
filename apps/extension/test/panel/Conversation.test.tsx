// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import type { HistoryItem, SessionHistory } from '@sidepiper/protocol';
import { afterEach, expect, test, vi } from 'vitest';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedConversation, type ScriptedServer } from './support/scriptedServer';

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

/** What the server would show: its history, and the text Claude is writing. */
function serverShows({ history, partial }: SessionHistory): { label: string; text: string }[] {
  const writing = partial === '' ? [] : [{ kind: 'assistant', text: partial } as const];
  return [...history, ...writing].map(({ kind, text }) => ({ label: LABELS[kind], text }));
}

const LABELS = { user: 'You', assistant: 'Claude', note: 'Note', error: 'Problem' } as const;

/** Waits until the panel shows exactly what the server has. */
async function untilSame(conversation: ScriptedConversation): Promise<void> {
  const expected = JSON.stringify(serverShows(conversation.contents()));
  await until(() => JSON.stringify(shownEntries()) === expected);
}

/** Ends the event stream, and waits until the extension has opened a new one. The clock must be under control. */
async function reconnect(server: ScriptedServer): Promise<void> {
  server.dropStreams();
  await until(() => server.streams === 0);
  while (server.streams === 0) {
    await vi.advanceTimersByTimeAsync(500);
    await settle();
  }
}

/** A conversation the panel opens by itself, because it was the last one used. Returns once it is loaded. */
async function openRemembered(history: readonly HistoryItem[] = [{ kind: 'user', text: 'Count to five' }]) {
  const server = await startScriptedServer();
  const conversation = server.conversation(history);
  const running = await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  return { server, conversation, running };
}

test('events that arrive while the history loads are neither lost nor repeated', async () => {
  const server = await startScriptedServer();
  const conversation = server.conversation();
  await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  const load = await server.next('GET', `/v1/sessions/${conversation.id}`);

  conversation.begin('Count to three');
  conversation.write('one, ');
  const loaded = conversation.contents();
  conversation.write('two, ');
  conversation.write('three');
  await settle();
  load.answer(200, loaded);
  await untilSame(conversation);

  conversation.end();
  await untilSame(conversation);
  expect(shownEntries()).toEqual([
    { label: 'You', text: 'Count to three' },
    { label: 'Claude', text: 'one, two, three' },
  ]);
});

test('when loads overlap, only the newest counts, and nothing that arrived meanwhile is lost', async () => {
  controlClock();
  const server = await startScriptedServer();
  const conversation = server.conversation();
  await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  const first = await server.next('GET', `/v1/sessions/${conversation.id}`);
  conversation.begin('Count to four');
  conversation.write('one, ');
  const older = conversation.contents();

  await reconnect(server);
  const second = await server.next('GET', `/v1/sessions/${conversation.id}`);
  conversation.write('two, ');
  second.answer(200, conversation.contents());
  conversation.write('three, ');
  await settle();
  first.answer(200, older);
  conversation.write('four');

  await untilSame(conversation);
  await settle();
  await untilSame(conversation);
});

test('a load that fails keeps what is shown, says so, and is tried again', async () => {
  controlClock();
  const { server, conversation } = await openRemembered();

  await reconnect(server);
  const reload = await server.next('GET', `/v1/sessions/${conversation.id}`);
  conversation.write('one');
  await settle();
  expect(shownEntries(), 'what was shown stays while it loads').toEqual([{ label: 'You', text: 'Count to five' }]);
  reload.answer(500, { error: 'Something broke.' });
  await until(() => screen.queryByText(/couldn't load all of this conversation/) !== null);
  expect(shownEntries()).toEqual([{ label: 'You', text: 'Count to five' }]);

  await vi.advanceTimersByTimeAsync(1000);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  expect(screen.queryByText(/couldn't load/)).toBeNull();
});

test('a missed event makes it load the history again', async () => {
  const { server, conversation } = await openRemembered();

  conversation.begin('Count to three');
  conversation.miss(() => {
    conversation.write('one, ');
  });
  conversation.write('two, ');
  await server.answerLoad(conversation);
  conversation.write('three');

  await untilSame(conversation);
  expect(shownEntries().at(-1)).toEqual({ label: 'Claude', text: 'one, two, three' });
});

test.each([
  [
    'while connected',
    (conversation: ScriptedConversation) => {
      conversation.delete();
    },
  ],
  [
    'while the connection was lost',
    (conversation: ScriptedConversation, server: ScriptedServer) => {
      conversation.miss(() => {
        conversation.delete();
      });
      server.dropStreams();
    },
  ],
])('a conversation deleted in another window %s is closed and forgotten', async (_when, deleteIt) => {
  const { server, conversation, running } = await openRemembered();

  deleteIt(conversation, server);

  await until(() => screen.queryByText(/no longer on the server/) !== null);
  expect(shownEntries()).toEqual([]);
  expect(screen.getByText(/Ask Claude anything/)).toBeDefined();
  expect(running.kept.conversation).toBeNull();
});

test('a reply in several parts, and one that starts over, show as Claude wrote them in the end', async () => {
  const { conversation } = await openRemembered([]);

  conversation.begin('What is the weather?');
  conversation.write('Let me ');
  conversation.write('Let me search.', { startsOver: true });
  conversation.add({ kind: 'assistant', text: 'Let me search.' });
  conversation.write('It is ');
  await untilSame(conversation);
  conversation.write('sunny.');
  conversation.end();

  await untilSame(conversation);
  expect(shownEntries().slice(1)).toEqual([
    { label: 'Claude', text: 'Let me search.' },
    { label: 'Claude', text: 'It is sunny.' },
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
