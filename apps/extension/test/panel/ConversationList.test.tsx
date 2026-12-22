// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { ConversationList } from '../../panel/chat/ConversationList';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const HOUR = 60 * 60 * 1000;

/** What each entry of the list says, top to bottom: the button that opens it, then the one that deletes it. */
function listed(): string[][] {
  return screen.queryAllByRole('listitem').map((item) => within(item).getAllByRole('button').map((button) => button.textContent));
}

/** Four conversations of this folder, used at different times. */
function fourConversations(server: ScriptedServer) {
  const now = Date.now();
  return {
    older: server.conversation([{ kind: 'user', text: 'Plan a trip' }], { updated: now - 3 * HOUR }),
    working: server.conversation([{ kind: 'user', text: 'Write a poem' }], { updated: now - HOUR, status: 'working', lastRequest: 'completed' }),
    failed: server.conversation([{ kind: 'user', text: 'Fix my code' }], { updated: now - 2 * HOUR, lastRequest: 'failed' }),
    // Started, but nothing was ever sent in it.
    empty: server.conversation([], { updated: now }),
  };
}

async function openList(server: ScriptedServer) {
  const running = await openSidePiper(server);
  render(<ConversationList mode="chat" />);
  await until(() => screen.queryByRole('heading') !== null && screen.queryByText(/Loading the list/) === null);
  return running;
}

/** As the computer writes them, in its own language, digits and order: the hour and minute, and the day of the month. */
const timeOf = (date: Date) => date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayOf = (date: Date) => new Intl.DateTimeFormat(undefined, { day: 'numeric' }).format(date);

// The oldest was used three hours before: at 9 that morning, or at 10 in the evening before.
test.each<[string, Date, (oldest: Date) => (title: string) => boolean]>([
  ['the time of one used today', new Date(2026, 11, 23, 12), (oldest) => (title) => title.startsWith(`Plan a trip${timeOf(oldest)}`)],
  [
    'the day of one used before today',
    new Date(2026, 11, 23, 1),
    (oldest) => (title) => title.startsWith('Plan a trip') && title.includes(dayOf(oldest)) && !title.includes(timeOf(oldest)),
  ],
])('the list shows conversations in which something was sent, newest first, with how they went and %s', async (_case, now, isOldestShown) => {
  vi.useFakeTimers({ toFake: ['Date'], now });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const server = await startScriptedServer();
  fourConversations(server);

  await openList(server);

  expect(listed()).toEqual([
    [expect.stringMatching(/^Write a poem.+Claude is working$/), 'Delete'],
    [expect.stringMatching(/^Fix my code.+The last request failed$/), 'Delete'],
    [expect.any(String), 'Delete'],
  ]);
  const oldest = listed()[2]?.[0] ?? '';
  expect(isOldestShown(new Date(now.getTime() - 3 * HOUR))(oldest), oldest).toBe(true);
  expect(screen.getAllByRole('button', { name: /^Delete/ }).map((button) => button.getAttribute('aria-label'))).toEqual([
    'Delete "Write a poem"',
    'Delete "Fix my code"',
    'Delete "Plan a trip"',
  ]);
  expect(screen.getByText(/Each folder you open in VS Code has its own/)).toBeDefined();
  expect(fakeVsCode.told.filter(({ type }) => type !== 'ready')).toEqual([]);
});

test('the list follows what happens while it is open', async () => {
  const server = await startScriptedServer();
  const { older, failed } = fourConversations(server);
  await openList(server);

  failed.begin('Try again');
  older.delete();
  const added = server.conversation([], { updated: Date.now() + HOUR });
  added.begin('Something new');

  await until(() => listed().length === 3 && listed()[0]?.[0]?.startsWith('Something new') === true);
  expect(listed().map(([title]) => title)).toEqual([
    expect.stringMatching(/^Something new.+Claude is working$/),
    expect.stringMatching(/^Write a poem/),
    expect.stringMatching(/^Fix my code.+Claude is working$/),
  ]);
});

test('an empty list says how to start', async () => {
  const server = await startScriptedServer();
  server.conversation([]);

  await openList(server);

  expect(screen.getByText('No conversations yet. Send a message to start one.')).toBeDefined();
  expect(listed()).toEqual([]);
});

test('deleting asks first, saying what is lost and what is not, and cancelling changes nothing', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  fourConversations(server);
  const running = await openList(server);
  running.answer = 'cancel';

  await user.click(screen.getByRole('button', { name: 'Delete "Plan a trip"' }));

  await until(() => running.asked.length === 1);
  expect(running.asked[0]).toEqual({
    message: 'Delete "Plan a trip"?',
    detail: expect.stringMatching(/removed from your server.*project are not affected.*Claude's own copy.*stays on the server.*delete it there/s) as string,
    action: 'Delete',
  });
  // Nothing removes that copy by itself, so nothing may be promised.
  expect(running.asked[0]?.detail).not.toMatch(/working|days/);
  await settle();
  expect(server.asked.filter(({ method }) => method === 'DELETE')).toEqual([]);
  expect(listed()).toHaveLength(3);
});

test('deleting a conversation in which Claude works also says that it stops, and then it leaves the list', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const { working } = fourConversations(server);
  const running = await openList(server);

  await user.click(screen.getByRole('button', { name: 'Delete "Write a poem"' }));

  const deleting = await server.next('DELETE', `/v1/sessions/${working.id}`);
  expect(running.asked[0]?.detail).toMatch(/Claude is still working on it, and stops/);
  expect(deleting.query.get('project')).toBe('project-one');
  working.delete();
  deleting.answer(200, {});
  await until(() => listed().length === 2);
  expect(listed().map(([title]) => title)).not.toContainEqual(expect.stringMatching(/Write a poem/));
});

test('a delete that fails keeps the conversation in the list and says why', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const { failed } = fourConversations(server);
  await openList(server);

  await user.click(screen.getByRole('button', { name: 'Delete "Fix my code"' }));
  (await server.next('DELETE', `/v1/sessions/${failed.id}`)).drop();

  await until(() => screen.getByRole('status').textContent.includes('couldn\'t delete "Fix my code"'));
  expect(screen.getByRole('status').textContent).toContain('Try again.');
  expect(listed()).toHaveLength(3);
});
