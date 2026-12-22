// @vitest-environment jsdom
import './support/fakeVsCode';
import type { HistoryItem } from '@sidepiper/protocol';
import { cleanup, render, screen } from '@testing-library/react';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, onTestFinished, test } from 'vitest';
import { controlClock, until } from '../../../../test/support/clock';
import { startRelay } from '../../../../test/support/relay';
import { Conversation } from '../../panel/chat/Conversation';
import { reconnect, shownEntries, untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const READY = { status: 'ready', path: 'C:\\photos' } as const;
const RESTARTED = 'The server restarted. Send your message again.';

const cutOff = (tool: string, target: string): HistoryItem => ({ kind: 'step', tool, target, status: 'stopped', interrupted: true });

/** Each entry of the conversation as words, in order. */
/** What each entry says, without the names of its buttons. */
const words = () =>
  [...screen.getByRole('region', { name: 'Conversation' }).children].map((entry) => {
    const copy = entry.cloneNode(true) as Element;
    for (const button of copy.querySelectorAll('button')) button.remove();
    return copy.textContent;
  });

/** What a screen reader has been given to say, oldest first. */
const announced = () => [...screen.getByRole('log', { name: 'New messages' }).children].map(({ textContent }) => textContent);

/** Opens a Code conversation that was used last. */
async function openCode(history: readonly HistoryItem[]) {
  const server = await startScriptedServer();
  const conversation = server.conversation(history, { mode: 'code' });
  await openSidePiper(server, { folder: READY, rememberedCode: conversation.id });
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  return { server, conversation };
}

test('a conversation with steps that a restart cut off says that each may or may not have finished, and what to do next', async () => {
  await openCode([
    { kind: 'user', text: 'Make the page and run it' },
    cutOff('edit_file', 'index.html'),
    cutOff('run_command', 'npm test'),
    cutOff('start_app', 'npm run dev'),
    { kind: 'error', text: RESTARTED },
  ]);

  expect(words()).toEqual([
    'YouMake the page and run it',
    'Changing index.html was cut off. It may or may not have finished, and Claude is told so.',
    'Running npm test was cut off. It may or may not have finished, and Claude is told so.',
    'Starting npm run dev was cut off. It may or may not have finished, and Claude is told so.',
    RESTARTED,
  ]);
  expect(shownEntries().at(-1)).toEqual({ label: 'Problem', text: RESTARTED });
  expect(announced(), 'nothing old is read out when a conversation opens').toEqual([]);
});

test('a restart of the server during a step shows once the panel is back, and the problem is read out once', async () => {
  controlClock();
  const { server, conversation } = await openCode([{ kind: 'user', text: 'Run the tests' }, { kind: 'step', tool: 'run_command', target: 'npm test', status: 'running' }]);

  conversation.miss(() => {
    conversation.replace(1, cutOff('run_command', 'npm test'));
    conversation.end('failed', { kind: 'error', text: RESTARTED });
  });
  await reconnect(server);
  await server.answerLoad(conversation);
  await untilSame(conversation);

  expect(words()).toEqual(['YouRun the tests', 'Running npm test was cut off. It may or may not have finished, and Claude is told so.', RESTARTED]);
  await until(() => announced().length > 0);
  expect(announced()).toEqual([`Problem: ${RESTARTED}`]);
});

/** An address on this computer where nothing listens. */
async function nowhere(): Promise<string> {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));
  return `http://127.0.0.1:${String(port)}`;
}

test('a conversation that can not load because the server can not be reached says so and what to do, and loads by itself once it can', async () => {
  const server = await startScriptedServer();
  const conversation = server.conversation([{ kind: 'user', text: 'Count to five' }]);
  const relay = await startRelay(await nowhere());
  onTestFinished(() => relay.close());
  await openSidePiper({ url: relay.url, key: server.key }, { remembered: conversation.id });
  render(<Conversation />);
  const loading = () => document.querySelector('.entries .loading')?.textContent;

  await until(() => loading() !== undefined && loading() !== 'Loading the conversation…');
  expect(loading()).toBe("SidePiper can't load this conversation while it can't reach your server. It keeps trying, and the conversation loads by itself once it can. The notice above says what you can do.");

  relay.retarget(server.url);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  expect(loading()).toBeUndefined();
}, 15_000);
