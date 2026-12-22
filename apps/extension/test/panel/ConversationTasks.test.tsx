// @vitest-environment jsdom
import './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import type { HistoryItem, ToolResult } from '@sidepiper/protocol';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { addPrograms, nodeRuns } from '../workspace/support/programs';
import { addFiles, temporaryFolder } from '../workspace/support/project';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedConversation } from './support/scriptedServer';

afterEach(cleanup);

const question = () => screen.queryByRole('region', { name: /^Claude wants/ });
const changed = () => screen.queryByRole('region', { name: /^Files Claude changed/ })?.textContent ?? '';
const apps = () => screen.queryAllByRole('region', { name: /^App / });
const steps = () => screen.getByRole('region', { name: 'Conversation' }).textContent;
/** Longer than a card needs before it takes an answer. */
const read = () => new Promise((resolve) => setTimeout(resolve, 600));
const created = (target: string): HistoryItem => ({ kind: 'step', tool: 'write_file', target, status: 'done', outcome: 'created' });

test('a task opened from the Agents tab shows only its own question, steps, changed files and apps', async () => {
  const user = userEvent.setup();
  const folder = await temporaryFolder();
  await addPrograms(folder);
  await addFiles(folder, { 'old.txt': 'one' });
  const server = await startScriptedServer();
  const header = server.conversation([{ kind: 'user', text: 'Make the header blue' }], { mode: 'code', status: 'working' });
  const footer = server.conversation([{ kind: 'user', text: 'Add a footer' }], { mode: 'code', status: 'working' });
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder }, rememberedCode: header.id, asked: [header.id, footer.id] });
  render(<Conversation mode="code" />);
  await server.answerLoad(header);
  await untilSame(header);
  /** Claude uses a tool in this task. Settles with its result. */
  const use = async ({ id }: ScriptedConversation, tool: string, args: object) => {
    server.push({ type: 'tool_call', sessionId: id, callId: randomUUID(), tool, args });
    const result = await server.next('POST', '/v1/tool-results');
    result.answer(200, {});
    return result.body as ToolResult;
  };
  const open = async (task: ScriptedConversation) => {
    running.sidePiper.receive({ type: 'openTask', id: task.id });
    await server.answerLoad(task);
    await untilSame(task);
  };
  await use(header, 'write_file', { path: 'header.html', content: '<h1>Blue</h1>' });
  header.add(created('header.html'));
  await use(footer, 'write_file', { path: 'footer.html', content: '<footer></footer>' });
  footer.add(created('footer.html'));
  const started = use(footer, 'start_app', { command: nodeRuns('serve.cjs') });
  server.push({ type: 'tool_call', sessionId: header.id, callId: randomUUID(), tool: 'delete_file', args: { path: 'old.txt' } });
  await until(() => question()?.textContent.includes('old.txt') === true);

  await open(footer);

  await until(() => question()?.textContent.includes('serve.cjs') === true);
  expect(changed()).toContain('footer.html');
  expect(changed()).not.toContain('header.html');
  expect(steps()).toContain('footer.html');
  expect(steps()).not.toContain('header.html');
  await read();
  await user.click(screen.getByRole('button', { name: 'Allow once' }));
  expect((await started).text).toMatch(/^Started app-1/);
  await until(() => apps().length === 1);

  await open(header);

  await until(() => question()?.textContent.includes('old.txt') === true);
  expect(changed()).toContain('header.html');
  expect(changed()).not.toContain('footer.html');
  expect(steps()).toContain('header.html');
  expect(steps()).not.toContain('footer.html');
  expect(apps()).toEqual([]);
  expect(within(screen.getByRole('region', { name: /^Claude wants/ })).queryByText(/serve\.cjs/)).toBeNull();
}, 40_000);
