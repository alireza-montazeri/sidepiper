// @vitest-environment jsdom
import './support/fakeVsCode';
import type { SessionMode } from '@sidepiper/protocol';
import { startChat } from '../../../server/test/support/startChat';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { read } from '../workspace/support/calls';
import { openProject } from '../workspace/support/project';
import { shownEntries, untilSame } from './support/onScreen';
import { openSidePiper, type RunningSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedConversation, type ScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const mainButton = () => screen.getByRole('button', { name: /^(Send|Sending…|Stop|Stopping…)$/ });
const FOUND = { text: '1\talbatross', isError: false };
const NOBODY_ASKED = { text: expect.stringMatching(/user isn't waiting/) as string, isError: true };

/** The first message in this tab is on its way, and the server has it, but hasn't answered yet. */
async function sendFirst(mode: SessionMode, user: UserEvent) {
  const { folder } = await openProject({ 'notes.txt': 'albatross' });
  const server = await startScriptedServer();
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder } });
  render(<Conversation mode={mode} />);
  await until(() => screen.queryByRole('textbox') !== null);
  await user.keyboard('What is this?');
  await until(() => mainButton().getAttribute('aria-disabled') === 'false');
  await user.keyboard('{Enter}');
  const start = await server.next('POST', '/v1/sessions');
  const conversation = server.conversation([], { mode });
  start.answer(200, { session: conversation.summary });
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  /** The rest of what the server does with a message. */
  const accept = async () => {
    conversation.begin('What is this?');
    message.answer(200, { session: conversation.summary });
    await server.answerLoad(conversation);
    await untilSame(conversation);
  };
  return { server, running, conversation, message, accept };
}

/** What Claude gets back for a call in this conversation. */
async function answerTo(server: ScriptedServer, { id }: ScriptedConversation): Promise<unknown> {
  server.push(read(id, 'notes.txt'));
  const result = await server.next('POST', '/v1/tool-results');
  result.answer(200, {});
  return result.body;
}

test('Claude can use the project from the user\'s message until its reply has ended, also while the message has no answer yet and after VS Code starts again', async () => {
  const { server, running, conversation, accept } = await sendFirst('code', userEvent.setup());

  expect(await answerTo(server, conversation), 'before the server has answered the message').toMatchObject(FOUND);
  await accept();
  cleanup();
  const waiting = read(conversation.id, 'notes.txt');
  server.waitingCalls = [waiting];
  await running.restart();
  const afterRestart = await server.next('POST', '/v1/tool-results');
  expect(afterRestart.body).toMatchObject({ callId: waiting.callId, ...FOUND });
  afterRestart.answer(200, {});

  conversation.end();
  expect(await answerTo(server, conversation)).toMatchObject(NOBODY_ASKED);
});

test('with the real server, Claude gets the files for one message after another, and for one it still works on when VS Code starts again', async () => {
  const user = userEvent.setup();
  const { folder } = await openProject({ 'notes.txt': 'albatross' });
  const readNotes = { call: { tool: 'read_file', args: { path: 'notes.txt' } } };
  const { server, claude, imitate } = await startChat({ reply: [readNotes, { write: 'Done.' }] });
  let running = await openSidePiper(server, { folder: { status: 'ready', path: folder } });
  render(<Conversation mode="code" />);
  await until(() => screen.queryByRole('textbox') !== null);
  const say = async (text: string) => {
    await user.keyboard(text);
    await until(() => mainButton().getAttribute('aria-disabled') === 'false');
    await user.keyboard('{Enter}');
  };
  const isAnswered = (count: number) => until(() => shownEntries().filter(({ text }) => text === 'Done.').length === count && mainButton().textContent === 'Send');

  await say('First');
  await isAnswered(1);
  expect(running.kept.openRequests, 'nothing is left open').toBeNull();
  await say('Second');
  await isAnswered(2);
  await imitate({ reply: ['hold', readNotes, { write: 'Done.' }] });
  await say('Third');
  await claude.holding();
  running = await running.restart();
  await claude.goOn();
  await until(async () => (await claude.received()).length === 3);
  await until(() => running.kept.openRequests === null);

  expect((await claude.received()).map(({ text, isError }) => ({ text, isError }))).toEqual([FOUND, FOUND, FOUND]);
});

test('a message in Chat lets nobody use the project', async () => {
  const { server, conversation, accept } = await sendFirst('chat', userEvent.setup());
  await accept();

  expect(await answerTo(server, conversation)).toMatchObject(NOBODY_ASKED);
});

test('a message that the server refused lets nobody use the project', async () => {
  const { server, conversation, message } = await sendFirst('code', userEvent.setup());
  message.answer(429, { error: 'Four conversations are already working. Wait until one is finished.' });
  await screen.findByRole('alert');

  expect(await answerTo(server, conversation)).toMatchObject(NOBODY_ASKED);
});

test.each<[string, (user: UserEvent, server: ScriptedServer, conversation: ScriptedConversation) => Promise<void>]>([
  ['stopped Claude', async (user, server) => {
    await user.click(mainButton());
    await server.next('POST', '/v1/sessions');
  }],
  ['deleted the conversation', async (user, server, { id }) => {
    await user.click(screen.getByRole('button', { name: 'Conversations' }));
    await user.click(screen.getByRole('button', { name: 'Delete "What is this?"' }));
    (await server.next('DELETE', `/v1/sessions/${id}`)).answer(200, {});
    await until(() => screen.queryByRole('button', { name: 'Delete "What is this?"' }) === null);
  }],
])('once the user has %s, nobody can use the project, even if the server says that Claude goes on', async (_what, act) => {
  const user = userEvent.setup();
  const { server, conversation, accept } = await sendFirst('code', user);
  await accept();

  await act(user, server, conversation);
  conversation.write('I go on.');

  expect(await answerTo(server, conversation)).toMatchObject(NOBODY_ASKED);
});

test('nothing of what the user asked for is kept for a server they have disconnected from', async () => {
  const { running, conversation, accept } = await sendFirst('code', userEvent.setup());
  await accept();
  const kept = (): RunningSidePiper['kept']['openRequests'] => running.kept.openRequests;
  expect(kept()?.conversations).toEqual([conversation.id]);

  await running.sidePiper.disconnect();
  await settle();

  expect(kept()).toBeNull();
});
