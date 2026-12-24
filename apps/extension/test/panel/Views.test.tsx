// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { ChatPanel } from '../../panel/ChatPanel';
import { ConnectionPanel } from '../../panel/ConnectionPanel';
import { SOME_KEY } from '../connection/support/connectTo';
import { always, startOddServer } from '../connection/support/oddServer';
import { remove } from '../workspace/support/calls';
import { addFiles, temporaryFolder } from '../workspace/support/project';
import { openSidePiper, SharedServer } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const button = (name: string) => screen.queryByRole('button', { name });
const tabs = () => screen.queryAllByRole('tab').map((tab) => tab.textContent);

test('without a server, the chat says so, and leads to where one is entered', async () => {
  const server = await startScriptedServer();
  const running = await openSidePiper(server, { shared: new SharedServer() });
  render(<ChatPanel />);

  await until(() => screen.queryByText("SidePiper isn't connected to a server yet.") !== null);
  expect(tabs()).toEqual([]);
  expect(screen.queryByLabelText('Server address')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Connect to your server' }));

  await until(() => running.helped.includes('showConnection'));
});

test('once connected, the chat has the tabs, and what belongs to the connection is only in the connection view', async () => {
  const server = await startScriptedServer();
  await openSidePiper(server);
  render(<ChatPanel />);
  await until(() => screen.queryByText('Connected')?.matches('[role=status]') === true);

  expect(tabs()).toEqual(['Chat', 'Code', 'Agents']);
  expect(screen.queryByText(new URL(server.url).host)).toBeNull();
  expect([button('Change server'), button('Disconnect')]).toEqual([null, null]);

  cleanup();
  render(<ConnectionPanel />);
  await until(() => screen.queryByText(new URL(server.url).host) !== null);
  expect(tabs()).toEqual([]);
});

test.each([
  ['Open chat', 'openChat'],
  ['Disconnect', 'askToDisconnect'],
  ['Settings', 'openSettings'],
] as const)('in the connection view, %s does what it says', async (name, asked) => {
  const server = await startScriptedServer();
  const running = await openSidePiper(server);
  render(<ConnectionPanel />);
  await until(() => button(name) !== null);

  await userEvent.click(screen.getByRole('button', { name }));

  await until(() => running.helped.includes(asked));
});

test('the connection view says when a task waits for an answer, until it has one', async () => {
  const folder = await temporaryFolder();
  await addFiles(folder, { 'old.txt': 'old' });
  const server = await startScriptedServer();
  const task = server.conversation([{ kind: 'user', text: 'Tidy up' }], { mode: 'code', status: 'working' });
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder }, asked: [task.id] });
  render(<ConnectionPanel />);
  await until(() => button('Open chat') !== null);
  expect(screen.queryByText(/needs you/)).toBeNull();

  const call = remove(task.id, 'old.txt');
  server.push(call);

  await until(() => screen.queryByText('1 task needs you.') !== null);
  expect(running.waiting).toBe(1);
  server.push({ type: 'tool_cancel', sessionId: call.sessionId, callId: call.callId });
  await until(() => screen.queryByText(/needs you/) === null);
});

test('Change server opens the form in the connection view, and the chat stays as it is', async () => {
  const server = await startScriptedServer();
  const running = await openSidePiper(server);
  render(<ConnectionPanel />);
  await until(() => button('Change server') !== null);

  await userEvent.click(screen.getByRole('button', { name: 'Change server' }));

  await until(() => screen.queryByLabelText('Server address') !== null);
  expect(running.helped, 'also from a notice in the chat, which is somewhere else').toContain('showConnection');
  cleanup();
  render(<ChatPanel />);
  await until(() => tabs().length === 3);
});

test('when the server refuses the key, the chat says that there is something to do, and where', async () => {
  const { url } = await startOddServer(always(401, JSON.stringify({ error: 'No.' })));
  await openSidePiper({ url, key: SOME_KEY });
  render(<ChatPanel />);

  await until(() => screen.queryByText("The server didn't accept this access key.") !== null);
  expect(button('Connect to your server')).not.toBeNull();
  expect(tabs()).toEqual([]);
});
