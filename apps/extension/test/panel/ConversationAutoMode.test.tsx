// @vitest-environment jsdom
import './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { ToolCallEvent, ToolResult } from '@sidepiper/protocol';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { addFiles, temporaryFolder, type Files } from '../workspace/support/project';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const card = () => screen.queryByRole('region', { name: /^Claude wants/ });
const accept = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Accept changes' });
const offered = () => [...accept().options].map(({ value }) => value);

/** A Code conversation on a project with these files, with a server that offers Auto mode unless told otherwise. */
async function openCode(files: Files = {}, { autoMode = true }: { readonly autoMode?: boolean } = {}) {
  const user = userEvent.setup();
  const folder = await temporaryFolder();
  await addFiles(folder, files);
  const server = await startScriptedServer(autoMode ? { autoMode } : {});
  const conversation = server.conversation([{ kind: 'user', text: 'Hello' }], { mode: 'code' });
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder }, rememberedCode: conversation.id });
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  /** Says what the message told the server, apart from its text. */
  const ask = async (text: string) => {
    await user.type(messageBox(), `${text}{Enter}`);
    const sent = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
    conversation.begin(text);
    sent.answer(200, { session: conversation.summary });
    await until(() => messageBox().value === '');
    expect(sent.body).toMatchObject({ text });
    return Object.fromEntries(Object.entries(sent.body as object).filter(([name]) => name !== 'text'));
  };
  const call = (tool: string, args: object, checked?: true) => {
    server.push({ type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), tool, args, ...(checked && { checked }) } satisfies ToolCallEvent);
  };
  const result = async () => {
    const sent = await server.next('POST', '/v1/tool-results');
    sent.answer(200, {});
    return sent.body as ToolResult;
  };
  const finish = async (reply: string) => {
    conversation.write(reply);
    conversation.end();
    await until(() => screen.queryByText(reply) !== null);
  };
  const turnOn = async () => {
    await user.selectOptions(accept(), 'autoMode');
    await until(() => accept().value === 'autoMode');
  };
  return { user, folder, server, conversation, running, ask, call, result, finish, turnOn };
}

test('Auto mode is on only after a yes to a warning, and then goes with every message of that conversation', async () => {
  const { user, running, ask, finish, turnOn } = await openCode();
  running.answer = 'cancel';
  await user.selectOptions(accept(), 'autoMode');
  await until(() => running.asked.length === 1);
  await settle();
  expect(accept().value).toBe('auto');
  const { message, detail } = running.asked[0] ?? {};
  expect(message).toMatch(/Auto mode/);
  expect(detail).toMatch(/runs commands on this computer without asking you.*can miss something.*from your next message.*this conversation only/s);
  expect(await ask('First')).toEqual({});
  await finish('Done 1.');

  running.answer = 'yes';
  await turnOn();
  expect(running.asksAlways, 'the setting for everything else stays').toBe(false);
  expect(await ask('Second')).toEqual({ autoMode: true });
  await finish('Done 2.');
  expect(await ask('Third')).toEqual({ autoMode: true });
  await finish('Done 3.');

  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await until(() => accept().value === 'auto');
});

test('a new conversation starts in Auto mode with its first message, and the one after it does not', async () => {
  const { user, server, turnOn } = await openCode();
  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await turnOn();

  await user.type(messageBox(), 'Tidy up{Enter}');
  const next = server.conversation([], { mode: 'code' });
  (await server.next('POST', '/v1/sessions')).answer(200, { session: next.summary });
  const message = await server.next('POST', `/v1/sessions/${next.id}/messages`);
  expect(message.body).toEqual({ text: 'Tidy up', autoMode: true });
  next.begin('Tidy up');
  message.answer(200, { session: next.summary });
  await server.answerLoad(next);
  await until(() => messageBox().value === '' && accept().value === 'autoMode');
  next.write('Tidied.');
  next.end();
  await untilSame(next);

  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await until(() => accept().value === 'auto');
});

test('in Auto mode a checked command, deletion or change to a risky file goes ahead without a question, also with Manual accept as the setting', async () => {
  const { folder, running, ask, call, result, turnOn } = await openCode({ 'old.txt': 'one' });
  running.asksAlways = true;
  await turnOn();
  await ask('Go on');

  call('run_command', { command: 'echo hello> ran.txt' }, true);
  expect(await result()).toMatchObject({ isError: false });
  call('delete_file', { path: 'old.txt' }, true);
  expect(await result()).toMatchObject({ outcome: 'deleted' });
  call('write_file', { path: '.vscode/tasks.json', content: '{}' }, true);
  expect(await result()).toMatchObject({ outcome: 'created' });
  call('write_file', { path: 'a.txt', content: 'x' }, true);
  expect(await result()).toMatchObject({ outcome: 'created' });

  expect((await readdir(folder)).sort()).toEqual(['.vscode', 'a.txt', 'ran.txt']);
});

test.each<[string, boolean, true | undefined]>([
  ['the server does not say that it was checked', true, undefined],
  ['the user has not turned on Auto mode, whatever the server says', false, true],
])('a command asks when %s', async (_why, isOn, checked) => {
  const { folder, ask, call, turnOn } = await openCode();
  if (isOn) await turnOn();
  await ask('Go on');

  call('run_command', { command: 'echo hello> ran.txt' }, checked);
  await until(() => card() !== null);
  await settle();
  expect(await readdir(folder)).toEqual([]);
});

test('turned off while Claude works, the next command asks at once', async () => {
  const { user, folder, running, ask, call, result, turnOn } = await openCode();
  await turnOn();
  await ask('Go on');
  call('run_command', { command: 'echo one> one.txt' }, true);
  await result();

  await user.selectOptions(accept(), 'manual');
  await until(() => accept().value === 'manual');
  expect(running.asksAlways).toBe(true);
  call('run_command', { command: 'echo two> two.txt' }, true);
  await until(() => card() !== null);
  expect(await readdir(folder)).toEqual(['one.txt']);
});

test('Auto mode opens no file that is off limits, and runs nothing that could not be shown', async () => {
  const { folder, ask, call, result, turnOn } = await openCode({ '.env': 'KEY=1' });
  await turnOn();
  await ask('Go on');

  call('write_file', { path: '.env', content: 'KEY=2' }, true);
  expect(await result()).toMatchObject({ isError: true });
  call('write_file', { path: '../outside.txt', content: 'x' }, true);
  expect(await result()).toMatchObject({ isError: true });
  call('run_command', { command: 'echo one> one.txt\necho two> two.txt' }, true);
  expect(await result()).toMatchObject({ isError: true });
  expect(await readdir(folder)).toEqual(['.env']);
});

test('a restart of VS Code turns Auto mode off', async () => {
  const { running, turnOn } = await openCode();
  await turnOn();

  const again = await running.restart();

  await until(() => accept().value === 'auto');
  expect(again.asked).toEqual([]);
});

test.each(['the same server', 'another server'])('after disconnecting, or a change of server, Auto mode is off with %s', async (which) => {
  const { user, running, server, turnOn } = await openCode();
  // For the next conversation, which is what shows after connecting again.
  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await turnOn();

  const next = which === 'another server' ? await startScriptedServer({ autoMode: true }) : server;
  if (next === server) await running.sidePiper.disconnect();
  running.sidePiper.receive({ type: 'connect', address: next.url, key: next.key });

  await until(() => accept().value === 'auto' && offered().includes('autoMode'));
});

test('deleting a conversation turns Auto mode off, also if the server brings it back under the same ID', async () => {
  const { user, server, conversation, turnOn } = await openCode();
  await turnOn();

  conversation.delete();
  await until(() => accept().value === 'auto');
  const back = server.conversation([{ kind: 'user', text: 'Back again' }], { mode: 'code', id: conversation.id });
  server.push({ type: 'session', sessionId: back.id, rev: 1, session: back.summary });
  await user.click(await screen.findByRole('button', { name: 'Conversations' }));
  await user.click(await screen.findByRole('button', { name: /^Back again/ }));
  await server.answerLoad(back);
  await untilSame(back);
  expect(accept().value).toBe('auto');
});

test('a server that has no Auto mode for a while does not bring it back on by itself', async () => {
  const { server, turnOn } = await openCode();
  await turnOn();

  for (const autoMode of [undefined, true]) {
    server.autoMode = autoMode;
    server.dropStreams();
    await until(() => offered().includes('autoMode') === (autoMode === true));
  }

  expect(accept().value).toBe('auto');
});

test('a server from before does not offer Auto mode, and its word that a call was checked counts for nothing', async () => {
  const { folder, ask, call } = await openCode({}, { autoMode: false });
  expect(offered()).toEqual(['manual', 'auto']);
  expect(await ask('Go on')).toEqual({});

  call('run_command', { command: 'echo hello> ran.txt' }, true);
  await until(() => card() !== null);
  expect(await readdir(folder)).toEqual([]);
});

test('what the check stopped shows as a step of its own', async () => {
  const server = await startScriptedServer({ autoMode: true });
  const step = { kind: 'step', tool: 'run_command', target: 'echo albatross', status: 'failed', blocked: true } as const;
  const conversation = server.conversation([{ kind: 'user', text: 'Hello' }, step], { mode: 'code' });
  await openSidePiper(server, { folder: { status: 'ready', path: await temporaryFolder() }, rememberedCode: conversation.id });
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);

  await until(() => screen.queryByText("Claude's safety check didn't allow running echo albatross") !== null);
});
