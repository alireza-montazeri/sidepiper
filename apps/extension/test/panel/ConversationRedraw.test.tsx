// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { openRemembered, shownEntries, untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedConversation } from './support/scriptedServer';

afterEach(cleanup);

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const mainButton = () => screen.getByRole('button', { name: /^(Send|Sending…|Stop|Stopping…)$/ });

/** As VS Code does to a panel that is hidden or moved: it is thrown away, with all it was told. */
function hide(): void {
  cleanup();
}

async function show(): Promise<void> {
  render(<Conversation />);
  await until(() => screen.queryByRole('textbox') !== null);
}

const REPLY: ((conversation: ScriptedConversation) => void)[] = [
  (conversation) => {
    conversation.begin('Count to three');
  },
  (conversation) => {
    conversation.write('One, ');
  },
  (conversation) => {
    conversation.write('two, ');
  },
  (conversation) => {
    conversation.write('three.');
  },
  (conversation) => {
    conversation.end('completed');
  },
];

test.each(REPLY.map((_step, index) => index))('a panel hidden before step %i of a reply and shown after it loses and repeats nothing', async (hiddenAt) => {
  const { conversation } = await openRemembered([]);
  for (const step of REPLY.slice(0, hiddenAt)) step(conversation);
  await untilSame(conversation);

  hide();
  REPLY[hiddenAt]?.(conversation);
  await settle();
  await show();
  await untilSame(conversation);
  for (const step of REPLY.slice(hiddenAt + 1)) step(conversation);

  await untilSame(conversation);
  expect(shownEntries()).toEqual([
    { label: 'You', text: 'Count to three' },
    { label: 'Claude', text: 'One, two, three.' },
  ]);
});

/** Types a message and sends it, in a conversation that is already open. */
async function sendHello(user: UserEvent, conversation: ScriptedConversation) {
  messageBox().focus();
  await user.keyboard('Hello');
  await until(() => mainButton().getAttribute('aria-disabled') === 'false');
  await user.keyboard('{Enter}');
  return conversation;
}

test('a message accepted while the panel was hidden is not left in the box', async () => {
  const user = userEvent.setup();
  const { server, conversation } = await openRemembered([]);
  await sendHello(user, conversation);
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);

  hide();
  conversation.begin('Hello');
  message.answer(200, { session: conversation.summary });
  await settle();
  await show();

  await untilSame(conversation);
  expect(messageBox().value).toBe('');
  expect(mainButton().textContent).toBe('Stop');
});

test('a message refused while the panel was hidden is still in the box, with the reason', async () => {
  const user = userEvent.setup();
  const { server, conversation } = await openRemembered([]);
  await sendHello(user, conversation);
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);

  hide();
  message.answer(409, { error: 'Claude is still working on your last message. Wait for the reply, or stop it, then send this message again.' });
  await settle();
  await show();

  expect(messageBox().value).toBe('Hello');
  expect(screen.getByRole('alert').textContent).toContain('Claude is still working on your last message.');
});

test('a message still on its way when the panel comes back stays until it is accepted, and is not sent twice', async () => {
  const user = userEvent.setup();
  const { server, conversation } = await openRemembered([]);
  await sendHello(user, conversation);
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);

  hide();
  await show();
  expect(messageBox().value).toBe('Hello');
  expect(mainButton().textContent).toBe('Sending…');
  await user.keyboard('{Enter}');
  conversation.begin('Hello');
  message.answer(200, { session: conversation.summary });

  await until(() => messageBox().value === '');
  await untilSame(conversation);
  expect(fakeVsCode.told.filter(({ type }) => type === 'send')).toHaveLength(1);
});

test('unsent text is still there when the panel comes back, and after VS Code starts again', async () => {
  const user = userEvent.setup();
  const { server, conversation, running } = await openRemembered();
  messageBox().focus();
  await user.keyboard('Not finished{Shift>}{Enter}{/Shift}yet');

  hide();
  await show();
  expect(messageBox().value).toBe('Not finished\nyet');

  hide();
  await running.restart();
  await show();
  await server.answerLoad(conversation);

  await untilSame(conversation);
  expect(messageBox().value).toBe('Not finished\nyet');
});

test('after VS Code starts again, the last conversation opens if the server still has it', async () => {
  const { server, conversation, running } = await openRemembered([
    { kind: 'user', text: 'Hi' },
    { kind: 'assistant', text: 'Hello!' },
  ]);
  hide();
  const other = server.conversation([{ kind: 'user', text: 'Another one' }]);

  await running.restart();
  await show();
  await server.answerLoad(conversation);

  await untilSame(conversation);
  expect(server.asked.some(({ path }) => path.startsWith(`/v1/sessions/${other.id}`))).toBe(false);
});

test("after VS Code starts again, a conversation the server doesn't have any more is forgotten", async () => {
  const { server, conversation, running } = await openRemembered();
  hide();
  // While VS Code was closed, so this SidePiper doesn't hear of it.
  conversation.miss(() => {
    conversation.delete();
  });

  const restarted = await running.restart();
  await show();

  await until(() => screen.queryByText(/Ask Claude anything/) !== null);
  expect(restarted.kept.chat.conversation).toBeNull();
  expect(server.asked.filter(({ path }) => path.startsWith('/v1/sessions/')), 'only the load before the restart').toHaveLength(1);
});

test('nothing is kept for a server the user has disconnected from', async () => {
  const user = userEvent.setup();
  const { conversation, running } = await openRemembered();
  messageBox().focus();
  await user.keyboard('Secret plan');
  await until(() => running.kept.chat.drafts[conversation.id]?.text === 'Secret plan');

  await running.sidePiper.disconnect();

  await until(() => screen.queryByText(/Ask Claude anything/) !== null);
  await until(() => Object.keys(running.kept.chat.drafts).length === 0);
  const nothing = { conversation: null, drafts: {} };
  expect(running.kept).toEqual({ ...running.kept, server: null, chat: nothing, code: nothing, openRequests: null, lastModel: null });
});

test('a new conversation that the user starts is the one that opens after a restart', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const running = await openSidePiper(server);
  await show();
  await user.keyboard('First');
  await until(() => mainButton().getAttribute('aria-disabled') === 'false');
  await user.keyboard('{Enter}');
  const start = await server.next('POST', '/v1/sessions');
  const conversation = server.conversation();
  start.answer(200, { session: conversation.summary });
  conversation.begin('First');
  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(200, { session: conversation.summary });
  await server.answerLoad(conversation);
  await untilSame(conversation);

  hide();
  await running.restart();
  await show();
  await server.answerLoad(conversation);

  await untilSame(conversation);
});
