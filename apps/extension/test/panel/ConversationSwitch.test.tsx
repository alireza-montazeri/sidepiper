// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { shownEntries, untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const mainButton = () => screen.getByRole('button', { name: /^(Send|Sending…|Stop|Stopping…)$/ });
const listButton = () => screen.getByRole('button', { name: 'Conversations' });

/** Opens the list and chooses one, with the keyboard alone. */
async function choose(user: UserEvent, title: string): Promise<void> {
  listButton().focus();
  await user.keyboard('{Enter}');
  const item = await screen.findByRole('button', { name: new RegExp(`^${title}`) });
  while (document.activeElement !== item) await user.tab();
  await user.keyboard('{Enter}');
}

/** Two conversations, the first one open. */
async function openTwo() {
  const server = await startScriptedServer();
  const cats = server.conversation([
    { kind: 'user', text: 'About cats' },
    { kind: 'assistant', text: 'Cats sleep a lot.' },
  ]);
  const dogs = server.conversation(
    [
      { kind: 'user', text: 'About dogs' },
      { kind: 'assistant', text: 'Dogs like walks.' },
    ],
    { updated: 2 },
  );
  const running = await openSidePiper(server, { remembered: cats.id });
  render(<Conversation />);
  await server.answerLoad(cats);
  await untilSame(cats);
  return { server, cats, dogs, running };
}

test('each conversation keeps its own unsent text, with the keyboard alone', async () => {
  const user = userEvent.setup();
  const { server, cats, dogs, running } = await openTwo();
  messageBox().focus();
  await user.keyboard('More about cats');

  await choose(user, 'About dogs');
  await server.answerLoad(dogs);
  await untilSame(dogs);
  expect(messageBox().value).toBe('');
  expect(document.activeElement, 'ready to write in it').toBe(messageBox());
  await user.keyboard('More about dogs');

  await choose(user, 'About cats');
  await server.answerLoad(cats);
  await untilSame(cats);
  expect(messageBox().value).toBe('More about cats');
  expect(running.kept.chat.conversation?.id).toBe(cats.id);

  await choose(user, 'About dogs');
  await server.answerLoad(dogs);
  await untilSame(dogs);
  expect(messageBox().value).toBe('More about dogs');
});

test('Escape closes the list and goes back to where it was opened', async () => {
  const user = userEvent.setup();
  await openTwo();
  listButton().focus();
  await user.keyboard('{Enter}');
  await screen.findByRole('heading', { name: 'Conversations in this folder' });
  await user.tab();

  await user.keyboard('{Escape}');

  expect(screen.queryByRole('heading', { name: 'Conversations in this folder' })).toBeNull();
  expect(document.activeElement).toBe(listButton());
  expect(shownEntries()).toEqual([
    { label: 'You', text: 'About cats' },
    { label: 'Claude', text: 'Cats sleep a lot.' },
  ]);
});

test('switching back and forth during a reply always shows the right conversation', async () => {
  const user = userEvent.setup();
  const { server, cats, dogs } = await openTwo();
  cats.begin('Tell me more');
  cats.write('They ');
  await untilSame(cats);

  await choose(user, 'About dogs');
  const lateDogs = await server.next('GET', `/v1/sessions/${dogs.id}`);
  cats.write('purr ');
  await choose(user, 'About cats');
  cats.write('and ');
  lateDogs.answer(200, dogs.contents());
  await server.answerLoad(cats);
  cats.write('nap.');

  await untilSame(cats);
  expect(shownEntries().at(-1)).toEqual({ label: 'Claude', text: 'They purr and nap.' });
  await choose(user, 'About dogs');
  await server.answerLoad(dogs);
  await untilSame(dogs);
});

test('deleting the open conversation leads to the empty state and discards its unsent text', async () => {
  const user = userEvent.setup();
  const { server, cats, running } = await openTwo();
  messageBox().focus();
  await user.keyboard('Never mind');
  await until(() => running.kept.chat.drafts[cats.id]?.text === 'Never mind');
  await user.click(listButton());

  await user.click(screen.getByRole('button', { name: 'Delete "About cats"' }));
  const deleting = await server.next('DELETE', `/v1/sessions/${cats.id}`);
  cats.delete();
  deleting.answer(200, {});
  await until(() => screen.queryAllByRole('listitem').length === 1);
  await user.click(screen.getByRole('button', { name: 'Close' }));

  expect(screen.getByText(/Ask Claude anything/)).toBeDefined();
  expect(screen.queryByText(/no longer on the server/), 'deleted here, so nobody needs to be told').toBeNull();
  expect(messageBox().value).toBe('');
  expect(running.kept.chat.conversation).toBeNull();
  await until(() => running.kept.chat.drafts[cats.id] === undefined);
});

test('deleting the open conversation while a message to it is on its way leaves nothing behind in the empty one', async () => {
  const user = userEvent.setup();
  const { server, cats } = await openTwo();
  messageBox().focus();
  await user.keyboard('One more thing');
  await until(() => mainButton().getAttribute('aria-disabled') === 'false');
  await user.keyboard('{Enter}');
  const message = await server.next('POST', `/v1/sessions/${cats.id}/messages`);
  await user.click(listButton());

  await user.click(screen.getByRole('button', { name: 'Delete "About cats"' }));
  const deleting = await server.next('DELETE', `/v1/sessions/${cats.id}`);
  cats.delete();
  deleting.answer(200, {});
  message.answer(404, { error: "This conversation doesn't exist any more. Start a new one." });
  await until(() => screen.queryAllByRole('listitem').length === 1);
  await user.click(screen.getByRole('button', { name: 'Close' }));

  await settle();
  expect(screen.getByText(/Ask Claude anything/)).toBeDefined();
  expect(screen.getByRole('alert').textContent).toBe('');
  expect(mainButton().textContent).toBe('Send');
});

test('a conversation left working by New conversation can be found in the list and stopped', async () => {
  const user = userEvent.setup();
  const { server, cats } = await openTwo();
  cats.begin('Count to a hundred');
  cats.write('One, two, ');
  await untilSame(cats);
  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await until(() => shownEntries().length === 0);

  await user.click(listButton());
  await user.click(screen.getByRole('button', { name: /^About cats.+Claude is working$/ }));
  await server.answerLoad(cats);
  await untilSame(cats);
  await user.click(mainButton());

  const stop = await server.next('POST', `/v1/sessions/${cats.id}/stop`);
  cats.end('stopped', { kind: 'note', text: 'Stopped.' });
  stop.answer(200, { session: cats.summary });
  await until(() => mainButton().textContent === 'Send');
});

test('text typed for a conversation that was deleted elsewhere waits in a new one', async () => {
  const user = userEvent.setup();
  const { cats } = await openTwo();
  messageBox().focus();
  await user.keyboard('Still want this');

  cats.delete();

  await until(() => screen.queryByText(/no longer on the server/) !== null);
  expect(messageBox().value).toBe('Still want this');
});

test('the list opens again where it was after the panel is drawn again', async () => {
  const user = userEvent.setup();
  await openTwo();
  await user.click(listButton());

  cleanup();
  render(<Conversation />);

  await screen.findByRole('heading', { name: 'Conversations in this folder' });
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});

test('a title with characters that show as nothing or turn the text around shows in the list, and in the question about deleting it, with a code for each', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  server.conversation([{ kind: 'user', text: 'About cats' }], { title: 'About \u202ecats\u200b' });
  const running = await openSidePiper(server);
  render(<Conversation />);
  const marked = 'About \\u{202e}cats\\u{200b}';
  await until(() => screen.queryByRole('button', { name: 'Conversations' }) !== null);

  await user.click(listButton());
  await user.click(await screen.findByRole('button', { name: `Delete "${marked}"` }));
  await until(() => running.asked.length === 1);

  expect(screen.getByRole('button', { name: new RegExp(`^${marked.replace(/[\\{}]/g, '\\$&')}`) })).toBeDefined();
  expect(running.asked[0]?.message).toBe(`Delete "${marked}"?`);
  const deleting = await server.next('DELETE');
  deleting.answer(500, { error: 'The disk is full.' });
  expect(await screen.findByText(new RegExp(`couldn't delete "${marked.replace(/[\\{}]/g, '\\$&')}"`))).toBeDefined();
});
