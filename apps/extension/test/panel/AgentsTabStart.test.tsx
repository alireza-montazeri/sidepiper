// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { startChat } from '../../../server/test/support/startChat';
import { Client } from '../../../server/test/support/client';
import { settle, until } from '../../../../test/support/clock';
import { Tabs } from '../../panel/tabs/Tabs';
import { remove } from '../workspace/support/calls';
import { addFiles, temporaryFolder } from '../workspace/support/project';
import { cards, selectedTab } from './support/agentsTab';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
/** What the box holds, once there is one. */
const typed = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' })?.value;
/** What the message box says went wrong. */
const problem = () => document.querySelector('#tab-panel-agents .composer [role=alert]')?.textContent ?? '';
/** What reached the server, in order, apart from health and events. */
const posts = (asked: readonly { readonly method: string; readonly path: string }[]) =>
  asked.filter(({ method }) => method === 'POST').map(({ path }) => path.replace(/[0-9a-f-]{36}/, 'ID'));

/** The panel of a window with a folder open, with the Agents tab in front. */
async function openAgentsTab(server: { readonly url: string; readonly key: string }) {
  const user = userEvent.setup();
  const folder = await temporaryFolder();
  await addFiles(folder, { 'old.txt': 'one' });
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder } });
  render(<Tabs />);
  await user.click(screen.getByRole('tab', { name: 'Agents' }));
  await until(() => screen.queryByRole('heading', { name: 'No tasks yet' }) !== null);
  await user.click(messageBox());
  /** Types the first message of a task and sends it, once it can be sent. */
  const start = async (text: string) => {
    await user.keyboard(text);
    await until(() => screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled') === 'false');
    await user.keyboard('{Enter}');
  };
  return { user, folder, running, start };
}

test('a task starts with its first message only, Claude may use the project from the start, and its card shows while the keyboard stays in the box', async () => {
  const server = await startScriptedServer({ models: ['haiku', 'sonnet'] });
  const { start, user } = await openAgentsTab(server);
  await user.selectOptions(screen.getByRole('combobox', { name: 'Model' }), 'sonnet');
  await user.click(messageBox());

  await start('Delete old.txt');
  const created = await server.next('POST', '/v1/sessions');
  expect(created.body).toEqual({ project: 'project-one', mode: 'code', env: { system: expect.any(String) as string }, model: 'sonnet' });
  const task = server.conversation([], { mode: 'code', created: 5 });
  created.answer(200, { session: task.summary });
  const message = await server.next('POST', `/v1/sessions/${task.id}/messages`);
  expect(message.body).toEqual({ text: 'Delete old.txt' });
  // Claude's first call can come before the server has answered.
  server.push(remove(task.id, 'old.txt'));
  await until(() => cards()[0]?.state === 'Needs approval');
  task.begin('Delete old.txt');
  message.answer(200, { session: task.summary });

  await until(() => messageBox().value === '');
  await until(() => cards()[0]?.title === 'Delete old.txt');
  expect(cards()).toEqual([{ title: 'Delete old.txt', state: 'Needs approval' }]);
  expect(selectedTab()).toBe('Agents');
  expect(document.activeElement).toBe(messageBox());
  expect(posts(server.asked)).toEqual(['/v1/sessions', '/v1/sessions/ID/messages']);
  expect(fakeVsCode.told.filter(({ type }) => type === 'send')).toHaveLength(1);
});

test('a task has its own model and effort, and what can get expensive does not go on to the next one', async () => {
  const server = await startScriptedServer({ models: ['sonnet'], otherModels: ['fable'], efforts: ['default', 'high', 'max'] });
  const { running, start, user } = await openAgentsTab(server);
  const model = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Model' });
  const effort = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Effort' });
  await user.selectOptions(model(), 'fable');
  await until(() => model().value === 'fable');
  const accept = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Accept changes' });
  await user.selectOptions(accept, 'manual');
  await until(() => accept.value === 'manual' && running.asksAlways);
  await user.selectOptions(effort(), 'max');
  await until(() => effort().value === 'max');
  expect(running.asked).toHaveLength(1);
  await user.click(messageBox());

  await start('Tidy up');
  const created = await server.next('POST', '/v1/sessions');
  expect(created.body).toMatchObject({ model: 'fable', effort: 'max' });
  const task = server.conversation([], { mode: 'code', model: 'fable', effort: 'max' });
  created.answer(200, { session: task.summary });
  const message = await server.next('POST', `/v1/sessions/${task.id}/messages`);
  expect(message.body).toEqual({ text: 'Tidy up' });
  task.begin('Tidy up');
  message.answer(200, { session: task.summary });

  await until(() => messageBox().value === '');
  expect([model().value, effort().value]).toEqual(['sonnet', 'default']);
});

test('Auto mode counts for one new task: its checked commands run without a question, and the next task starts without it', async () => {
  const server = await startScriptedServer({ autoMode: true });
  const { running, start, user } = await openAgentsTab(server);
  const accept = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Accept changes' });
  await user.selectOptions(accept(), 'autoMode');
  await until(() => accept().value === 'autoMode');
  expect(running.asked).toHaveLength(1);
  expect(running.asked[0]?.detail).toMatch(/for the next task only.*open it and choose something else/s);
  await user.click(messageBox());

  await start('Tidy up');
  const task = server.conversation([], { mode: 'code' });
  (await server.next('POST', '/v1/sessions')).answer(200, { session: task.summary });
  const message = await server.next('POST', `/v1/sessions/${task.id}/messages`);
  expect(message.body).toEqual({ text: 'Tidy up', autoMode: true });
  task.begin('Tidy up');
  message.answer(200, { session: task.summary });
  await until(() => messageBox().value === '');
  expect(accept().value).toBe('auto');

  server.push({ type: 'tool_call', sessionId: task.id, callId: crypto.randomUUID(), tool: 'run_command', args: { command: 'echo hello' }, checked: true });
  expect((await server.next('POST', '/v1/tool-results')).body).toMatchObject({ isError: false });
  expect(running.waiting).toBe(0);
});

test('turned off after a first message that may have arrived, the task it was for asks too', async () => {
  const server = await startScriptedServer({ autoMode: true });
  const { running, start, user } = await openAgentsTab(server);
  const accept = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Accept changes' });
  await user.selectOptions(accept(), 'autoMode');
  await until(() => accept().value === 'autoMode');
  await user.click(messageBox());
  await start('Tidy up');
  const task = server.conversation([], { mode: 'code' });
  (await server.next('POST', '/v1/sessions')).answer(200, { session: task.summary });
  (await server.next('POST', `/v1/sessions/${task.id}/messages`)).drop();
  (await server.next('GET', `/v1/sessions/${task.id}`)).drop();
  await until(() => problem() !== '');

  await user.selectOptions(accept(), 'auto');
  await until(() => accept().value === 'auto');
  task.begin('Tidy up');
  server.push({ type: 'tool_call', sessionId: task.id, callId: crypto.randomUUID(), tool: 'run_command', args: { command: 'echo hello' }, checked: true });

  await until(() => running.waiting === 1);
});

test('a task whose first message was refused does not keep Auto mode', async () => {
  const server = await startScriptedServer({ autoMode: true });
  const { start, user } = await openAgentsTab(server);
  const accept = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Accept changes' });
  await user.selectOptions(accept(), 'autoMode');
  await until(() => accept().value === 'autoMode');
  await user.click(messageBox());
  await start('Tidy up');
  const task = server.conversation([], { mode: 'code' });
  (await server.next('POST', '/v1/sessions')).answer(200, { session: task.summary });
  (await server.next('POST', `/v1/sessions/${task.id}/messages`)).answer(400, { error: 'This message is too long.' });
  await until(() => problem() !== '');
  expect(accept().value, 'for the next try').toBe('autoMode');

  task.begin('Sent from somewhere else');
  await user.click(await screen.findByRole('button', { name: /^Open/ }));
  await server.answerLoad(task);

  await until(() => screen.getByRole('tab', { name: /^Code/ }).getAttribute('aria-selected') === 'true');
  await until(() => accept().value === 'auto');
});

test('each failure keeps the text and says what to do next, and every try after the first goes to the same conversation, also after VS Code starts again', async () => {
  const server = await startScriptedServer();
  const { running, start, user } = await openAgentsTab(server);

  await start('Add a footer');
  (await server.next('POST', '/v1/sessions')).answer(503, {});
  await until(() => problem().includes("it isn't SidePiper."));
  expect(messageBox().value).toBe('Add a footer');

  await user.keyboard('{Enter}');
  const task = server.conversation([], { mode: 'code', created: 5 });
  (await server.next('POST', '/v1/sessions')).answer(200, { session: task.summary });
  (await server.next('POST', `/v1/sessions/${task.id}/messages`)).answer(400, { error: 'This message is too long. Shorten it, or send it in parts.' });
  await until(() => problem() === 'This message is too long.You can fix this yourself.Shorten it, or send it in parts.Copy details for support');
  expect(messageBox().value).toBe('Add a footer');
  expect(cards()).toEqual([]);

  cleanup();
  await running.restart();
  render(<Tabs />);
  await until(() => screen.queryByRole('button', { name: 'Send' })?.getAttribute('aria-disabled') === 'false');
  expect(messageBox().value).toBe('Add a footer');
  await user.click(messageBox());
  await user.keyboard('{Enter}');
  const dropped = await server.next('POST', `/v1/sessions/${task.id}/messages`);
  dropped.drop();
  (await server.next('GET', `/v1/sessions/${task.id}`)).answer(200, task.contents());
  await until(() => problem() !== '');
  expect(messageBox().value).toBe('Add a footer');

  await user.keyboard('{Enter}');
  const accepted = await server.next('POST', `/v1/sessions/${task.id}/messages`);
  task.begin('Add a footer');
  accepted.answer(200, { session: task.summary });
  await until(() => messageBox().value === '');
  await until(() => cards().length === 1);
  expect(cards()).toEqual([{ title: 'Add a footer', state: 'Working' }]);
  expect(problem()).toBe('');
  expect(posts(server.asked)).toEqual(['/v1/sessions', '/v1/sessions', ...Array<string>(3).fill('/v1/sessions/ID/messages')]);
});

test('a first message that arrived although no answer came is not sent again', async () => {
  const server = await startScriptedServer();
  const { start } = await openAgentsTab(server);
  await start('Add a footer');
  const task = server.conversation([], { mode: 'code', created: 5 });
  (await server.next('POST', '/v1/sessions')).answer(200, { session: task.summary });

  (await server.next('POST', `/v1/sessions/${task.id}/messages`)).drop();
  task.begin('Add a footer');
  (await server.next('GET', `/v1/sessions/${task.id}`)).answer(200, task.contents());

  await until(() => messageBox().value === '');
  await until(() => cards().length === 1);
  expect(cards()).toEqual([{ title: 'Add a footer', state: 'Working' }]);
  await settle();
  expect(posts(server.asked)).toEqual(['/v1/sessions', '/v1/sessions/ID/messages']);
});

test('a first message whose arrival SidePiper could not check is not sent again once the server says the task works', async () => {
  const server = await startScriptedServer();
  const { start, user } = await openAgentsTab(server);
  await start('Add a footer');
  const task = server.conversation([], { mode: 'code', created: 5 });
  (await server.next('POST', '/v1/sessions')).answer(200, { session: task.summary });
  (await server.next('POST', `/v1/sessions/${task.id}/messages`)).drop();
  (await server.next('GET', `/v1/sessions/${task.id}`)).drop();
  await until(() => problem() !== '');
  expect(messageBox().value).toBe('Add a footer');

  task.begin('Add a footer');
  await until(() => cards().length === 1);
  await user.keyboard('{Enter}');

  await until(() => messageBox().value === '');
  await settle();
  expect(problem()).toBe('');
  expect(posts(server.asked)).toEqual(['/v1/sessions', '/v1/sessions/ID/messages']);
});

test('text changed after a first message that arrived unseen stays in the box, with what happened, and is never sent to that task', async () => {
  const server = await startScriptedServer();
  const { start, user } = await openAgentsTab(server);
  await start('Add a footer');
  const task = server.conversation([], { mode: 'code', created: 5 });
  (await server.next('POST', '/v1/sessions')).answer(200, { session: task.summary });
  (await server.next('POST', `/v1/sessions/${task.id}/messages`)).drop();
  (await server.next('GET', `/v1/sessions/${task.id}`)).drop();
  await until(() => problem() !== '');
  task.begin('Add a footer');
  await until(() => cards().length === 1);

  await user.clear(messageBox());
  await user.keyboard('Add a header too');
  await user.keyboard('{Enter}');

  await until(() => problem().startsWith('Your first message had arrived'));
  expect(problem()).toBe(
    "Your first message had arrived after all, so the task started with it.You can fix this yourself.What you changed since wasn't sent. Send it to start another task, or clear the box.Copy details for support",
  );
  expect(messageBox().value).toBe('Add a header too');
  await settle();
  expect(posts(server.asked)).toEqual(['/v1/sessions', '/v1/sessions/ID/messages']);

  await user.keyboard('{Enter}');
  const next = await server.next('POST', '/v1/sessions');
  expect(next.body).toMatchObject({ project: 'project-one', mode: 'code' });
});

test('what is typed stays when the panel is drawn again and after VS Code starts again', async () => {
  const server = await startScriptedServer();
  const { running, user } = await openAgentsTab(server);
  await user.keyboard('Plan the menu');
  await settle();

  cleanup();
  render(<Tabs />);
  await until(() => typed() === 'Plan the menu');
  cleanup();
  await running.restart();
  render(<Tabs />);
  await until(() => typed() === 'Plan the menu');
});

test('with four conversations working, also in other windows, the box says that they count and how to free a place, and keeps the text', async () => {
  const { server, claude } = await startChat({ reply: ['hold', { write: 'Done' }] });
  const elsewhere = await Client.connect(server, 'project-two');
  const busy = [];
  for (let count = 0; count < 4; count += 1) {
    const id = await elsewhere.start();
    await elsewhere.say(id, 'Work');
    busy.push(id);
  }
  const { start, user } = await openAgentsTab(server);

  await start('Fix the footer');

  await until(() => problem() !== '');
  expect(problem()).toMatch(/^4 conversations are already working.*other windows and on other computers count too.*stop one/s);
  expect(messageBox().value).toBe('Fix the footer');
  await claude.holding(4);
  await claude.goOn();
  await elsewhere.ended(busy[0] ?? '');
  await user.keyboard('{Enter}');
  await until(() => cards().length === 1);
  const mine = await Client.connect(server);
  expect(mine.listed, 'no empty conversation left behind').toHaveLength(1);
}, 20_000);

test('a task can start with one of the skills on the server, and Claude Code gets it as its own command', async () => {
  const { server, claude } = await startChat({ reply: [{ write: 'Done' }] });
  const { user } = await openAgentsTab(server);
  await user.keyboard('/');
  await until(() => screen.queryByRole('option', { name: /^\/simplify / }) !== null);

  await user.keyboard('sim{Tab}the footer{Enter}');

  await until(() => cards().length === 1);
  expect(cards()[0]?.title).toBe('/simplify the footer');
  await until(() => cards()[0]?.state === 'Completed');
  expect((await claude.asked()).at(-1)?.known).toContain('user: [skill simplify] the footer');
}, 20_000);

test('without a folder that Claude can work on there is no box, and a message that comes anyway starts nothing', async () => {
  const server = await startScriptedServer();
  const running = await openSidePiper(server, { folder: { status: 'noFolder' } });
  render(<Tabs />);
  await userEvent.setup().click(screen.getByRole('tab', { name: 'Agents' }));
  await until(() => screen.queryByRole('heading', { name: 'Open a folder first' }) !== null);
  expect(screen.queryByRole('textbox', { name: 'Message to Claude' })).toBeNull();

  running.sidePiper.receive({ type: 'draft', mode: 'agents', key: 'new', text: 'Fix the footer' });
  running.sidePiper.receive({ type: 'send', mode: 'agents', id: randomUUID(), key: 'new', text: 'Fix the footer' });
  await settle();

  expect(posts(server.asked)).toEqual([]);
});
