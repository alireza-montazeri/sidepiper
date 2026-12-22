// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { AgentsTab } from '../../panel/agents/AgentsTab';
import type { ProjectFolder } from '../../src/workspace/toolCallControl';
import { temporaryFolder } from '../workspace/support/project';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const HOUR = 60 * 60 * 1000;

/** Each card, top to bottom, as a screen reader names and describes it. */
function cards(): { readonly title: string; readonly state: string }[] {
  const list = screen.queryByRole('list', { name: 'Tasks' });
  if (!list) return [];
  return within(list)
    .queryAllByRole('article')
    .map((card) => {
      const titleId = card.getAttribute('aria-labelledby') ?? '';
      const stateId = card.getAttribute('aria-describedby') ?? '';
      return { title: document.getElementById(titleId)?.textContent ?? '', state: document.getElementById(stateId)?.textContent ?? '' };
    });
}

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
});

const PAUSE = /^Tasks pause while this computer is off or VS Code is closed, and go on when you open this folder again\.$/;

test('the line at the top counts what is working, the tab says when tasks pause, and a task that ends shows it without being opened', async () => {
  const server = await startScriptedServer();
  const first = server.conversation([{ kind: 'user', text: 'Fix the footer' }], { mode: 'code', created: 1, status: 'working' });
  server.conversation([{ kind: 'user', text: 'Plan the menu' }], { mode: 'code', created: 2, status: 'working' });
  await openAgents(server);

  expect(screen.getByRole('status', { name: 'Tasks' }).textContent).toBe('Nothing needs you. 2 tasks are working.');
  expect(screen.getByText(PAUSE)).toBeDefined();

  first.end('failed');

  await until(() => cards()[1]?.state === 'Failed. Open it to see what happened.');
  expect(screen.getByRole('status', { name: 'Tasks' }).textContent).toBe('Nothing needs you. 1 task is working.');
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
  expect(screen.getByText(/^A task is a conversation in the Code tab.*Start one there/)).toBeDefined();
  expect(screen.getByText(PAUSE)).toBeDefined();
});
