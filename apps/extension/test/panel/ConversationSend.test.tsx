// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { MAX_TEXT_BYTES } from '@sidepiper/protocol';
import { afterEach, expect, test } from 'vitest';
import { startChat } from '../../../server/test/support/startChat';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { StatusNotice } from '../../panel/status/StatusNotice';
import { openRemembered, reconnect, serverShows, shownEntries, untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedConversation, type ScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const mainButton = () => screen.getByRole('button', { name: /^(Send|Sending…|Stop|Stopping…)$/ });
const alertText = () => screen.getByRole('alert').textContent;
const sent = () => fakeVsCode.told.filter(({ type }) => type === 'send');
const stopped = () => fakeVsCode.told.filter(({ type }) => type === 'stop');

/** Types, and waits until Send can be pressed, which it can only once SidePiper is connected. */
async function typeReady(user: UserEvent, keys: string): Promise<void> {
  await user.keyboard(keys);
  await until(() => mainButton().getAttribute('aria-disabled') === 'false');
}

/** The panel, ready for a first message. */
async function openEmpty() {
  const server = await startScriptedServer();
  const running = await openSidePiper(server);
  render(<Conversation />);
  await until(() => screen.queryByRole('textbox') !== null);
  return { server, running };
}

/** Lets the server create the conversation that the first message asked for. */
async function acceptStart(server: ScriptedServer): Promise<ScriptedConversation> {
  const start = await server.next('POST', '/v1/sessions');
  expect(start.body, "the server's first model, when none was chosen").toEqual({ project: 'project-one', mode: 'chat', model: 'haiku' });
  const conversation = server.conversation();
  start.answer(200, { session: conversation.summary });
  return conversation;
}

test('Enter sends, Shift+Enter adds a line, and the box empties only once the server has accepted the message', async () => {
  const user = userEvent.setup();
  const { server } = await openEmpty();

  expect(document.activeElement, 'ready to type').toBe(messageBox());
  await typeReady(user, 'Hello{Shift>}{Enter}{/Shift}world');
  await user.keyboard('{Enter}');
  const conversation = await acceptStart(server);
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  expect(message.body).toEqual({ text: 'Hello\nworld' });
  await settle();
  expect(messageBox().value, 'not before the server has accepted it').toBe('Hello\nworld');

  conversation.begin('Hello\nworld');
  message.answer(200, { session: conversation.summary });
  await server.answerLoad(conversation);

  await until(() => messageBox().value === '');
  await untilSame(conversation);
  expect(shownEntries()).toEqual([{ label: 'You', text: 'Hello\nworld' }]);
});

test.each([
  ['the notice about an API key', { state: 'signedIn', version: '2.1.351', billing: 'apiKey' }, /uses an API key/],
  ['the notice that Claude is not signed in', { state: 'signedOut', version: '2.1.351' }, /isn't signed in/],
] as const)('a message is sent while %s shows, because the notice only informs', async (_case, claude, notice) => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  server.claude = claude;
  await openSidePiper(server);
  render(
    <>
      <StatusNotice />
      <Conversation />
    </>,
  );
  await until(() => screen.queryByRole('textbox') !== null);
  await until(() => notice.test(screen.getByRole('status', { name: 'Notice' }).textContent));

  await user.click(messageBox());
  await typeReady(user, 'Hello');
  await user.keyboard('{Enter}');
  const conversation = await acceptStart(server);
  expect((await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).body).toEqual({ text: 'Hello' });
});

test("a failed send keeps the text and says what to do in the server's words, and trying again uses the same conversation", async () => {
  const user = userEvent.setup();
  const { server } = await openEmpty();
  await typeReady(user, 'Hello');
  await user.keyboard('{Enter}');
  const conversation = await acceptStart(server);

  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(429, {
    error: "4 conversations are already working, and the server can't do more at once. Wait until one is finished, or stop one, then send your message again.",
  });

  await until(() => alertText().includes('4 conversations are already working'));
  expect(alertText()).toContain('Wait until one is finished, or stop one, then send your message again.');
  expect(messageBox().value).toBe('Hello');

  await user.keyboard('{Enter}');
  const again = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  expect(again.body).toEqual({ text: 'Hello' });
  expect(server.asked.filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toHaveLength(1);
});

test('an Enter that only confirms a word, as when typing Japanese, does not send', async () => {
  await openEmpty();
  fireEvent.change(messageBox(), { target: { value: 'にほんご' } });
  await until(() => mainButton().getAttribute('aria-disabled') === 'false');

  fireEvent.keyDown(messageBox(), { key: 'Enter', isComposing: true });
  await settle();
  expect(sent()).toEqual([]);

  fireEvent.keyDown(messageBox(), { key: 'Enter' });
  await until(() => sent().length === 1);
});

test('a message that is too long says so before it is sent, and is not sent', async () => {
  const user = userEvent.setup();
  await openEmpty();
  await typeReady(user, 'a');
  // Two bytes each, so it is too long in bytes long before it is in letters.
  await user.paste('é'.repeat(MAX_TEXT_BYTES / 2 + 1));

  await until(() => alertText().includes('too long'));
  await user.keyboard('{Enter}');
  await settle();
  expect(sent()).toEqual([]);
});

test.each([
  ['arrived', true, ''],
  ["didn't arrive", false, 'Hello'],
])('a message that got no answer because the connection dropped is taken as sent only if it %s', async (_how, arrives, leftInBox) => {
  controlClock();
  const { server, conversation } = await openRemembered([]);
  // Not as a user types, which waits on the clock that this test holds still.
  fireEvent.change(messageBox(), { target: { value: 'Hello' } });
  fireEvent.keyDown(messageBox(), { key: 'Enter' });
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);

  if (arrives) {
    conversation.miss(() => {
      conversation.begin('Hello');
    });
  }
  message.drop();
  await reconnect(server);
  await server.answerLoad(conversation);
  await server.answerLoad(conversation);

  await untilSame(conversation);
  await until(() => mainButton().textContent !== 'Sending…');
  expect(messageBox().value).toBe(leftInBox);
  if (!arrives) expect(alertText()).toContain("didn't reach the server");
});

test('while Claude works, the user can type but not send, and Send becomes Stop', async () => {
  const user = userEvent.setup();
  const chat = await startChat({ reply: [{ write: 'One, ' }, 'hold', { write: 'two.' }] });
  const running = await openSidePiper(chat.server);
  render(<Conversation />);
  await until(() => screen.queryByRole('textbox') !== null);

  await typeReady(user, 'Count to two');
  await user.keyboard('{Enter}');
  await until(() => shownEntries().at(-1)?.text === 'One, ');
  expect(mainButton().textContent).toBe('Stop');
  await user.keyboard('And then?{Enter}');
  await settle();
  expect(messageBox().value).toBe('And then?');
  expect(sent()).toHaveLength(1);

  await chat.claude.goOn();
  await until(() => mainButton().textContent === 'Send');
  const id = running.kept.chat.conversation?.id ?? '';
  expect(shownEntries()).toEqual(serverShows(await chat.client.load(id)));
  expect(shownEntries().at(-1)).toEqual({ label: 'Claude', text: 'One, two.' });
});

test('something shows that Claude is working before its first word', async () => {
  const user = userEvent.setup();
  const { server } = await openEmpty();
  await typeReady(user, 'Think hard');
  await user.keyboard('{Enter}');
  const conversation = await acceptStart(server);
  conversation.begin('Think hard');
  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(200, { session: conversation.summary });
  await server.answerLoad(conversation);

  await until(() => screen.queryByText('Claude is working…') !== null);
  conversation.write('Done');
  await until(() => screen.queryByText('Claude is working…') === null);
});

/** A conversation in which Claude is writing a reply. */
async function openWorking() {
  const opened = await openRemembered([]);
  opened.conversation.begin('Count to a hundred');
  opened.conversation.write('One, two, ');
  await untilSame(opened.conversation);
  await until(() => mainButton().textContent === 'Stop');
  return opened;
}

test('Stop shows that it is stopping until the reply has ended, with the keyboard alone', async () => {
  const user = userEvent.setup();
  const { server, conversation } = await openWorking();
  messageBox().focus();

  // Past Attach and the model.
  for (let tabs = 0; tabs < 3; tabs++) await user.tab();
  expect(document.activeElement).toBe(mainButton());
  await user.keyboard('{Enter}');
  const stop = await server.next('POST', `/v1/sessions/${conversation.id}/stop`);
  await until(() => mainButton().textContent === 'Stopping…');
  await user.keyboard('{Enter}');

  conversation.end('stopped', { kind: 'note', text: 'Stopped.' });
  stop.answer(200, { session: conversation.summary });
  await until(() => mainButton().textContent === 'Send');
  await untilSame(conversation);
  expect(shownEntries().slice(1)).toEqual([
    { label: 'Claude', text: 'One, two, ' },
    { label: 'Note', text: 'Stopped.' },
  ]);
  expect(stopped(), 'pressed twice, sent once').toHaveLength(1);
});

test('the second click of a double click on Send does not press Stop', async () => {
  const user = userEvent.setup();
  const { server } = await openEmpty();
  await typeReady(user, 'Hello');

  await user.pointer({ keys: '[MouseLeft]', target: mainButton() });
  const conversation = await acceptStart(server);
  conversation.begin('Hello');
  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(200, { session: conversation.summary });
  await server.answerLoad(conversation);
  await until(() => mainButton().textContent === 'Stop');
  fireEvent.click(mainButton(), { detail: 2 });

  await settle();
  expect(stopped()).toEqual([]);
  await user.click(mainButton());
  await until(() => stopped().length === 1);
});

test('New conversation starts again, and the next message goes to a new one', async () => {
  const user = userEvent.setup();
  const { server, conversation, running } = await openRemembered([
    { kind: 'user', text: 'Hi' },
    { kind: 'assistant', text: 'Hello!' },
  ]);

  await user.click(screen.getByRole('button', { name: 'New conversation' }));

  await until(() => shownEntries().length === 0);
  expect(screen.getByText(/Ask Claude anything/)).toBeDefined();
  expect(running.kept.chat.conversation).toBeNull();
  messageBox().focus();
  await user.keyboard('Something else{Enter}');
  const next = await acceptStart(server);
  expect(next.id).not.toBe(conversation.id);
});

test('a message to a conversation deleted elsewhere says so, keeps the text, and sending again starts a new one', async () => {
  const user = userEvent.setup();
  const { server, conversation, running } = await openRemembered([
    { kind: 'user', text: 'Hi' },
    { kind: 'assistant', text: 'Hello!' },
  ]);
  messageBox().focus();
  await typeReady(user, 'Hello');
  await user.keyboard('{Enter}');

  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(404, {
    error: "This conversation doesn't exist any more. Start a new one.",
  });

  await until(() => screen.queryByText(/no longer on the server/) !== null);
  expect(alertText()).toContain('Send it again to start a new conversation.');
  expect(messageBox().value).toBe('Hello');
  expect(running.kept.chat.conversation).toBeNull();

  await user.keyboard('{Enter}');
  const next = await acceptStart(server);
  expect(next.id).not.toBe(conversation.id);
  expect((await server.next('POST', `/v1/sessions/${next.id}/messages`)).body).toEqual({ text: 'Hello' });
});
