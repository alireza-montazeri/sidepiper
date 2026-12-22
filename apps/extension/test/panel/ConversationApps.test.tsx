// @vitest-environment jsdom
import './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolResult } from '@sidepiper/protocol';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { addProgram, addPrograms, nodeRuns, startedIn, stillRunning } from '../workspace/support/programs';
import { temporaryFolder } from '../workspace/support/project';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

/** Listens on a free port of 127.0.0.1 once a file called "go" is in its folder, and writes "port-<port>". */
const LATE_SERVER = `
  const { existsSync, writeFileSync } = require('node:fs');
  writeFileSync('pid-' + process.pid, '');
  console.log('Waiting for go');
  const check = setInterval(() => {
    if (!existsSync('go')) return;
    clearInterval(check);
    const server = require('node:http').createServer((request, response) => response.end('hello'));
    server.listen(0, '127.0.0.1', () => writeFileSync('port-' + server.address().port, ''));
  }, 20);`;

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const question = () => screen.queryByRole('region', { name: /^Claude wants/ });
const apps = () => screen.queryAllByRole('region', { name: /^App / });
const app = (name: RegExp) => screen.getByRole('region', { name });
const button = (name: string) => screen.getByRole('button', { name });
/** Longer than a card needs before it takes an answer. */
const read = () => new Promise((resolve) => setTimeout(resolve, 600));

/** A Code conversation in which the user has asked for something, on a project with the test programs. */
async function working() {
  const user = userEvent.setup();
  const folder = await temporaryFolder();
  await addPrograms(folder);
  await addProgram(folder, 'late.cjs', LATE_SERVER);
  await addProgram(folder, 'fail.cjs', `console.log('Starting'); console.error('Port 3000 is already in use.'); process.exitCode = 1;`);
  const server = await startScriptedServer();
  const conversation = server.conversation([{ kind: 'user', text: 'Hello' }], { mode: 'code' });
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder }, rememberedCode: conversation.id });
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  const ask = async (text: string) => {
    await user.type(messageBox(), `${text}{Enter}`);
    const sent = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
    conversation.begin(text);
    sent.answer(200, { session: conversation.summary });
    await until(() => messageBox().value === '');
  };
  await ask('Make a site and run it.');
  /** Claude uses a tool. Settles with its result. */
  const use = async (tool: string, args: object) => {
    server.push({ type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), tool, args });
    const result = await server.next('POST', '/v1/tool-results');
    result.answer(200, {});
    return result.body as ToolResult;
  };
  /** As use, after the user allows it once. */
  const allowed = async (tool: string, args: object) => {
    const result = use(tool, args);
    await until(() => question() !== null);
    await read();
    await user.click(button('Allow once'));
    return result;
  };
  const ports = async () => (await readdir(folder)).filter((name) => name.startsWith('port-')).map((name) => Number(name.slice(5)));
  return { user, folder, server, conversation, running, ask, use, allowed, ports };
}

test('an app shows while it starts, then with its address and Open, and Stop ends it with everything it started', async () => {
  const { user, folder, running, allowed, ports } = await working();
  const command = nodeRuns('late.cjs');

  const started = allowed('start_app', { command });
  await until(() => apps().length === 1);
  const card = app(/^App /);
  expect(within(card).getByText((_, element) => element?.tagName === 'BDO').textContent).toBe(command);
  expect(card.textContent).toMatch(/Starting/);
  expect(within(card).queryByRole('button', { name: 'Open' }), 'no address yet').toBeNull();

  await writeFile(join(folder, 'go'), '');
  await until(() => /Running at http:\/\/localhost:\d+\//.test(card.textContent));
  const [port] = await ports();
  expect(card.textContent).toContain(`Running at http://localhost:${String(port)}/`);
  expect((await started).text).toMatch(/^Started app-1\. It listens at/);
  await user.click(within(card).getByRole('button', { name: 'Open' }));
  expect(running.opened).toEqual([`http://localhost:${String(port)}/`]);

  const programs = await startedIn(folder);
  within(card).getByRole('button', { name: 'Stop' }).focus();
  await user.keyboard('{Enter}');
  await until(() => card.textContent.includes('Stopped'));
  expect(await stillRunning(programs)).toEqual([]);
  expect(within(card).queryByRole('button', { name: 'Open' })).toBeNull();
  expect(document.activeElement, 'not nowhere').toBe(messageBox());
  within(card).getByRole('button', { name: 'Remove' }).focus();
  await user.keyboard('{Enter}');
  expect(apps()).toEqual([]);
  expect(document.activeElement, 'not nowhere').toBe(messageBox());
}, 40_000);

test('an app that ends by itself says so, with what it printed last', async () => {
  const { allowed } = await working();

  expect((await allowed('start_app', { command: nodeRuns('fail.cjs') })).isError).toBe(true);

  await until(() => apps().length === 1);
  const card = app(/^App /);
  expect(card.textContent).toMatch(/Ended by itself, with exit code 1/);
  expect(card.textContent).toMatch(/Starting\s*Port 3000 is already in use\./);
  expect(within(card).queryByRole('button', { name: 'Stop' })).toBeNull();
  expect(within(card).getByRole('button', { name: 'Remove' })).toBeDefined();
}, 30_000);

test('two apps run at once, each with its own card, and they keep running after Claude\'s answer', async () => {
  const { allowed, conversation } = await working();

  await allowed('start_app', { command: `${nodeRuns('serve.cjs')} one` });
  await allowed('start_app', { command: `${nodeRuns('serve.cjs')} two` });
  conversation.write('Both run.');
  conversation.end();

  await until(() => apps().length === 2 && apps().every((card) => /Running at http:\/\/localhost:\d+\//.test(card.textContent)));
  expect(apps().map((card) => within(card).getByText((_, element) => element?.tagName === 'BDO').textContent)).toEqual([
    `${nodeRuns('serve.cjs')} one`,
    `${nodeRuns('serve.cjs')} two`,
  ]);
}, 40_000);

test('the list of changed files, and the question before undo, say that Undo doesn\'t cover what commands did, only once one has run', async () => {
  const { user, allowed, use, running, conversation } = await working();
  await use('write_file', { path: 'index.html', content: '<h1>Photos</h1>' });
  const list = () => screen.getByRole('region', { name: /^Files Claude changed/ });
  await until(() => screen.queryByRole('region', { name: /^Files Claude changed/ }) !== null);
  expect(list().textContent).not.toMatch(/command/i);

  await allowed('run_command', { command: 'echo done' });

  await until(() => list().textContent.includes("Commands ran in this conversation. Undo doesn't cover what they did."));
  conversation.write('Done.');
  conversation.end();
  await until(() => screen.queryByText('Done.') !== null);
  running.choice = null;
  await user.click(button('Undo all'));
  await until(() => running.choices.length === 1);
  expect(running.choices[0]?.detail).toMatch(/A command that ran in this conversation may be why a file changed afterwards\. Undo doesn't cover what commands did\./);
}, 40_000);

test('the question before deleting a conversation says that its apps stop, and then they do', async () => {
  const { user, allowed, server, conversation, running, folder } = await working();
  await allowed('start_app', { command: nodeRuns('serve.cjs') });
  await until(() => apps().length === 1);
  const programs = await startedIn(folder);
  conversation.write('It runs.');
  conversation.end();
  await until(() => screen.queryByText('It runs.') !== null);

  await user.click(button('Conversations'));
  await user.click(await screen.findByRole('button', { name: 'Delete "Hello"' }));
  const deleting = await server.next('DELETE', `/v1/sessions/${conversation.id}`);
  expect(running.asked[0]?.detail).toMatch(/Its apps stop\./);
  conversation.delete();
  deleting.answer(200, {});

  await until(async () => (await stillRunning(programs)).length === 0);
}, 40_000);
