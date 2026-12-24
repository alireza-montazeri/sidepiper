// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { AgentsTab } from '../../panel/agents/AgentsTab';
import { Tabs } from '../../panel/tabs/Tabs';
import type { ProjectFolder } from '../../src/workspace/toolCallControl';
import { remove } from '../workspace/support/calls';
import { addFiles, temporaryFolder } from '../workspace/support/project';
import { cards, selectedTab, summary } from './support/agentsTab';
import { reconnect } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedConversation, type ScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const HOUR = 60 * 60 * 1000;

/** The Agents tab of a window with a folder open, connected to this server. */
async function openAgents(server: ScriptedServer, folder?: ProjectFolder) {
  const running = await openSidePiper(server, { folder: folder ?? { status: 'ready', path: await temporaryFolder() } });
  render(<AgentsTab />);
  await until(() => screen.queryByText(/Loading the tasks/) === null && screen.queryAllByRole('heading').length > 0);
  return running;
}

test('each Code conversation of this folder is a card, newest first, with its title, how it went, and when it last did something', async () => {
  const server = await startScriptedServer();
  const now = Date.now();
  const code = (text: string, created: number, details: object) =>
    server.conversation([{ kind: 'user', text }], { mode: 'code', created, updated: now - created * HOUR, ...details });
  code('Plan the menu', 1, { lastRequest: 'completed' });
  code('Fix the footer', 4, { status: 'working' });
  code('Make it faster', 2, { lastRequest: 'failed' });
  code('Translate the page', 3, { lastRequest: 'stopped' });
  server.conversation([{ kind: 'user', text: 'Tell me a joke' }], { mode: 'chat', created: 5 });
  server.conversation([], { mode: 'code', created: 6 });

  await openAgents(server);

  expect(cards()).toEqual([
    { title: 'Fix the footer', state: 'Working' },
    { title: 'Translate the page', state: 'Stopped' },
    { title: 'Make it faster', state: 'Failed. Open it to see what happened.' },
    { title: 'Plan the menu', state: 'Completed' },
  ]);
  const times = within(screen.getByRole('list', { name: 'Tasks' }))
    .getAllByRole('article')
    .map((card) => card.querySelector('time')?.getAttribute('dateTime'));
  expect(times).toEqual([4, 3, 2, 1].map((created) => new Date(now - created * HOUR).toISOString()));
  expect(news(), 'what the tab shows when it opens is not news').toEqual([]);
});

test('a failed task says on its card what happened, in the first sentence of the problem', async () => {
  const server = await startScriptedServer();
  const task = server.conversation([{ kind: 'user', text: 'Fix the footer' }], { mode: 'code', status: 'working' });
  await openAgents(server);

  task.end('failed', {
    kind: 'error',
    text: "Claude Code on the server isn't signed in, or its sign-in has ended. Ask whoever set up the server to sign it in again, then send your message again.",
    actor: 'owner',
    cause: 'signedOut',
  });

  await until(() => cards()[0]?.state !== 'Working');
  expect(cards()).toEqual([{ title: 'Fix the footer', state: "Failed: Claude Code on the server isn't signed in, or its sign-in has ended." }]);
});

const PAUSE = /^Tasks pause while this computer is off or VS Code is closed, and go on when you open this folder again\.$/;

test('the line at the top counts what is working, the tab says when tasks pause, and a task that ends shows it without being opened', async () => {
  const server = await startScriptedServer();
  const first = server.conversation([{ kind: 'user', text: 'Fix the footer' }], { mode: 'code', created: 1, status: 'working' });
  server.conversation([{ kind: 'user', text: 'Plan the menu' }], { mode: 'code', created: 2, status: 'working' });
  await openAgents(server);

  expect(summary()).toBe('Nothing needs you. 2 tasks are working.');
  expect(screen.getByText(PAUSE)).toBeDefined();

  first.end('failed');

  await until(() => cards()[1]?.state === 'Failed. Open it to see what happened.');
  expect(summary()).toBe('Nothing needs you. 1 task is working.');
  expect(screen.getByText(PAUSE)).toBeDefined();
});

test('the keyboard alone reaches every card, in the order they are shown', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  for (const [created, text] of ['Plan the menu', 'Fix the footer', 'Make it faster'].entries()) {
    server.conversation([{ kind: 'user', text }], { mode: 'code', created });
  }
  await openAgents(server);

  const reached: string[] = [];
  for (let presses = 0; presses < 10; presses += 1) {
    await user.tab();
    const card = document.activeElement?.closest('article');
    const title = card ? document.getElementById(card.getAttribute('aria-labelledby') ?? '')?.textContent : undefined;
    if (title && reached.at(-1) !== title) reached.push(title);
  }

  expect(reached.slice(0, 3)).toEqual(['Make it faster', 'Fix the footer', 'Plan the menu']);
});

test.each<[ProjectFolder, string]>([
  [{ status: 'noFolder' }, 'Open a folder first'],
  [{ status: 'notLocal' }, "This folder isn't on this computer"],
  [{ status: 'restricted' }, "VS Code doesn't trust this folder yet"],
])('while Claude can\'t work on the folder (%j), the tab explains it as the Code tab does, and shows the tasks once it can', async (folder, explanation) => {
  const server = await startScriptedServer();
  server.conversation([{ kind: 'user', text: 'Fix the footer' }], { mode: 'code' });

  const running = await openAgents(server, folder);

  expect(screen.getByRole('heading', { name: explanation })).toBeDefined();
  expect(cards()).toEqual([]);
  running.changeFolder({ status: 'ready', path: await temporaryFolder() });
  await until(() => cards().length === 1);
});

test('without tasks, the tab says what a task is and how to start one', async () => {
  const server = await startScriptedServer();
  server.conversation([{ kind: 'user', text: 'Tell me a joke' }], { mode: 'chat' });
  server.conversation([], { mode: 'code' });

  await openAgents(server);

  expect(screen.queryByRole('list', { name: 'Tasks' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'No tasks yet' })).toBeDefined();
  expect(screen.getByText(/^A task is a conversation in the Code tab.*Write what you want done in the box below to start one/)).toBeDefined();
  expect(screen.getByText(PAUSE)).toBeDefined();
});

/** Two tasks that Claude works on, in a folder with old.txt, which Claude may only delete after a yes. */
async function twoWorking({ isDrawn = true } = {}) {
  const folder = await temporaryFolder();
  await addFiles(folder, { 'old.txt': 'one', 'other.txt': 'two' });
  const server = await startScriptedServer();
  const footer = server.conversation([{ kind: 'user', text: 'Fix the footer' }], { mode: 'code', created: 1, updated: 10, status: 'working' });
  const menu = server.conversation([{ kind: 'user', text: 'Plan the menu' }], { mode: 'code', created: 2, updated: 10, status: 'working' });
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder }, asked: [footer.id, menu.id] });
  if (isDrawn) {
    render(<AgentsTab />);
    await until(() => cards().length === 2);
  }
  /** Claude asks to delete a file. Returns the call. */
  const ask = (conversation: ScriptedConversation, path = 'old.txt') => {
    const call = remove(conversation.id, path);
    server.push(call);
    return call;
  };
  return { server, running, footer, menu, ask };
}

test('a task that waits for an answer says so, and the line at the top and the number on the icon count it', async () => {
  const { server, running, footer, ask } = await twoWorking();

  const { sessionId, callId } = ask(footer);

  await until(() => cards()[1]?.state === 'Needs approval');
  expect(cards()[0]?.state).toBe('Working');
  expect(summary()).toBe('1 task needs you. 1 is working.');
  expect(running.waiting).toBe(1);

  server.push({ type: 'tool_cancel', sessionId, callId });

  await until(() => cards()[1]?.state === 'Working');
  expect(summary()).toBe('Nothing needs you. 2 tasks are working.');
  expect(running.waiting).toBe(0);
});

test('a question in a task whose first message is still on its way shows at once as the first card, also after the server lists conversations without it', async () => {
  const { server, running, ask } = await twoWorking();
  running.sidePiper.receive({ type: 'send', mode: 'code', id: randomUUID(), key: 'new', text: 'Add a footer' });
  const start = await server.next('POST', '/v1/sessions');
  const added = server.conversation([], { mode: 'code', created: 3, updated: 10 });
  start.answer(200, { session: added.summary });
  await server.next('POST', `/v1/sessions/${added.id}/messages`);

  server.waitingCalls = [ask(added)];

  await until(() => cards()[0]?.state === 'Needs approval');
  expect(cards()).toEqual([
    { title: 'Untitled conversation', state: 'Needs approval' },
    { title: 'Plan the menu', state: 'Working' },
    { title: 'Fix the footer', state: 'Working' },
  ]);
  expect(summary()).toBe('1 task needs you. 2 are working.');
  expect(running.waiting).toBe(1);

  // The list was made just before the conversation was.
  server.conversations.delete(added.id);
  server.dropStreams();
  await until(() => server.streams === 0);
  await until(() => server.streams === 1);
  // With the new list, because this server has not said when.
  await until(() => screen.getAllByRole('article')[0]?.querySelector('time') === null);
  await settle();

  expect(cards()[0]).toEqual({ title: 'Untitled conversation', state: 'Needs approval' });
  expect(summary()).toBe('1 task needs you. 2 are working.');
  expect(running.waiting).toBe(1);
});

/** What a screen reader was told about tasks, oldest first. */
function news(): string[] {
  return within(screen.getByRole('log', { name: 'Task news' }))
    .queryAllByRole('paragraph')
    .map((said) => said.textContent);
}

test('a screen reader hears once of each task that comes to need you, completes or fails, and of nothing else', async () => {
  const { server, footer, menu, ask } = await twoWorking();
  const heard: string[] = [];
  /** Waits for the next thing said, and keeps it. */
  const hear = async () => {
    const before = news().at(-1);
    await until(() => news().at(-1) !== before);
    heard.push(...news().slice(-1));
  };
  await settle();
  expect(news(), 'nothing when the tab opens').toEqual([]);

  const first = ask(footer);
  await hear();
  menu.add({ kind: 'step', tool: 'read_file', target: 'index.html', status: 'running' });
  menu.write('Thinking');
  server.push({ type: 'tool_cancel', sessionId: first.sessionId, callId: first.callId });
  await until(() => cards()[1]?.state === 'Working');
  menu.end('completed');
  await hear();
  const second = ask(footer);
  await hear();
  server.push({ type: 'tool_cancel', sessionId: second.sessionId, callId: second.callId });
  footer.end('failed');
  await hear();
  menu.miss(() => {
    menu.end('completed');
  });
  server.push({ type: 'session', sessionId: menu.id, rev: menu.rev, session: menu.summary });
  await settle();

  expect(heard).toEqual([
    '"Fix the footer" needs approval.',
    '"Plan the menu" is completed.',
    '"Fix the footer" needs approval.',
    '"Fix the footer" failed.',
  ]);
  expect(news(), 'nothing more, and nothing twice').toEqual(heard.slice(-3));
});

test('a title with characters that show as nothing or turn the text around shows, and is read aloud, with a code for each', async () => {
  const server = await startScriptedServer();
  const task = server.conversation([{ kind: 'user', text: 'Fix the footer' }], { mode: 'code', status: 'working', title: 'Fix the \u202efooter\u200b' });
  await openAgents(server);
  const marked = 'Fix the \\u{202e}footer\\u{200b}';

  task.end('completed');
  await until(() => news().length === 1);

  expect(cards()).toEqual([{ title: marked, state: 'Completed' }]);
  expect(screen.getByRole('button', { name: `Open "${marked}"` })).toBeDefined();
  expect(news()).toEqual([`"${marked}" is completed.`]);
});

test('the problem on the card of a failed task shows, and is read aloud, with a code for each hidden character', async () => {
  const server = await startScriptedServer();
  const task = server.conversation([{ kind: 'user', text: 'Fix the footer' }], { mode: 'code', status: 'working' });
  await openAgents(server);

  task.end('failed', { kind: 'error', text: 'Claude stopped\u202e here. Send your message again.', actor: 'user' });

  await until(() => cards()[0]?.state !== 'Working');
  expect(cards()).toEqual([{ title: 'Fix the footer', state: 'Failed: Claude stopped\\u{202e} here.' }]);
});

test('a task deleted while it waits for an answer goes, and nothing counts it any more', async () => {
  const { running, footer, ask } = await twoWorking();
  ask(footer);
  await until(() => running.waiting === 1);

  footer.delete();

  await until(() => cards().length === 1);
  expect(cards()).toEqual([{ title: 'Plan the menu', state: 'Working' }]);
  expect(summary()).toBe('Nothing needs you. 1 task is working.');
  expect(running.waiting).toBe(0);
});

test('while the connection is lost, the cards keep their last state and the tab says it may be out of date', async () => {
  controlClock();
  const { server, footer, ask } = await twoWorking();
  ask(footer);
  await until(() => cards()[1]?.state === 'Needs approval');
  expect(screen.queryByText(OUT_OF_DATE)).toBeNull();

  server.dropStreams();

  await until(() => screen.queryByText(OUT_OF_DATE) !== null);
  expect(cards()).toEqual([
    { title: 'Plan the menu', state: 'Working' },
    { title: 'Fix the footer', state: 'Needs approval' },
  ]);
  await reconnect(server);
  await until(() => screen.queryByText(OUT_OF_DATE) === null);
});

const OUT_OF_DATE = /^SidePiper can't reach the server now, so this may be out of date\.$/;

/** The whole panel below the connection status, with the Agents tab in front. */
async function inTabs(user: UserEvent) {
  render(<Tabs />);
  await user.click(screen.getByRole('tab', { name: 'Agents' }));
}

const codeTab = () => within(screen.getByRole('tabpanel', { name: /^Code/ }));

test('Open on a card shows that task in the Code tab, with the keyboard in its message box', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const footer = server.conversation([{ kind: 'user', text: 'Fix the footer' }, { kind: 'assistant', text: 'Fixed it.' }], { mode: 'code', created: 1 });
  server.conversation([{ kind: 'user', text: 'Plan the menu' }], { mode: 'code', created: 2, status: 'working' });
  await openSidePiper(server, { folder: { status: 'ready', path: await temporaryFolder() } });
  await inTabs(user);
  await until(() => cards().length === 2);

  await user.click(screen.getByRole('button', { name: 'Open "Fix the footer"' }));

  expect(fakeVsCode.told.filter(({ type }) => type === 'openTask')).toEqual([{ type: 'openTask', id: footer.id }]);
  await server.answerLoad(footer);
  await until(() => codeTab().queryByText('Fixed it.') !== null);
  expect(selectedTab()).toMatch(/^Code/);
  await until(() => document.activeElement === codeTab().getByRole('textbox', { name: 'Message to Claude' }));
});

test('Review shows the task at its question, with the keyboard on the question but on none of its buttons, and never answers it', async () => {
  const user = userEvent.setup();
  const { server, footer, ask } = await twoWorking({ isDrawn: false });
  await inTabs(user);
  await until(() => cards().length === 2);
  ask(footer);
  const review = await screen.findByRole('button', { name: 'Review "Fix the footer"' });
  expect(screen.queryByRole('button', { name: 'Open "Fix the footer"' }), 'Review instead').toBeNull();

  review.focus();
  await user.keyboard('{Enter}');

  await server.answerLoad(footer);
  const question = await codeTab().findByRole('region', { name: 'Claude wants to delete a file' });
  await until(() => document.activeElement === question);
  expect(selectedTab()).toMatch(/^Code/);
  await user.keyboard('{Enter} ');
  await settle();
  expect(fakeVsCode.told.filter(({ type }) => type === 'openTask')).toEqual([{ type: 'openTask', id: footer.id }]);
  expect(fakeVsCode.told.filter(({ type }) => type === 'answerApproval')).toEqual([]);
  expect(codeTab().getByRole('region', { name: 'Claude wants to delete a file' })).toBe(question);
});

const stopsAsked = (server: ScriptedServer) => server.asked.filter(({ method, path }) => method === 'POST' && path.endsWith('/stop')).map(({ path }) => path);

test('Stop on a card stops that task only, a question it waited with goes at once, and the keyboard stays on the card', async () => {
  const user = userEvent.setup();
  const { server, running, footer, menu, ask } = await twoWorking();
  ask(footer);
  await until(() => cards()[1]?.state === 'Needs approval');

  await user.click(screen.getByRole('button', { name: 'Stop "Fix the footer"' }));

  const stop = await server.next('POST', `/v1/sessions/${footer.id}/stop`);
  expect(fakeVsCode.told.filter(({ type }) => type === 'stopTask')).toEqual([{ type: 'stopTask', id: footer.id }]);
  await until(() => running.waiting === 0);
  expect(cards()[1]?.state).toBe('Working');
  expect(screen.getByRole('button', { name: 'Stop "Fix the footer"' }).textContent).toBe('Stopping…');
  expect(screen.getByRole('button', { name: 'Stop "Fix the footer"' }).getAttribute('aria-disabled')).toBe('true');
  footer.end('stopped');
  stop.answer(200, { session: footer.summary });
  await until(() => cards()[1]?.state === 'Stopped');
  expect(screen.queryByRole('button', { name: 'Stop "Fix the footer"' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open "Fix the footer"' }));
  expect(cards()[0]?.state).toBe('Working');
  expect(stopsAsked(server)).toEqual([`/v1/sessions/${footer.id}/stop`]);
  expect(menu.summary.status).toBe('working');
});

test('a stop that fails says so and what to do next, and Stop can be pressed again', async () => {
  const user = userEvent.setup();
  const { server, menu } = await twoWorking();

  await user.click(screen.getByRole('button', { name: 'Stop "Plan the menu"' }));
  (await server.next('POST', `/v1/sessions/${menu.id}/stop`)).answer(503, { error: { code: 'unavailable', message: 'Busy.' } });

  const problem = await screen.findByRole('alert', { name: 'Problem' });
  await until(() => problem.textContent.includes("SidePiper couldn't stop Claude."));
  expect(problem.textContent).toContain('Press Stop again.');
  const again = screen.getByRole('button', { name: 'Stop "Plan the menu"' });
  expect(again.textContent).toBe('Stop');
  await user.click(again);
  await server.next('POST', `/v1/sessions/${menu.id}/stop`);
  await until(() => problem.textContent === '');
});
