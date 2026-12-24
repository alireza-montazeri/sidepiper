// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import type { ToolCallEvent } from '@sidepiper/protocol';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { MARK, nodeRuns, timesRun } from '../workspace/support/programs';
import { addFiles, temporaryFolder } from '../workspace/support/project';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const card = () => screen.queryByRole('region', { name: /^Claude wants/ });
const allow = () => within(card() ?? document.body).getByRole('button', { name: 'Allow once' });

test('while SidePiper reconnects, the card stays but can\'t be answered, not even by a message from the panel, and works again if Claude still waits', async () => {
  controlClock();
  const folder = await temporaryFolder();
  await addFiles(folder, { 'mark.cjs': MARK });
  const server = await startScriptedServer();
  const conversation = server.conversation([{ kind: 'user', text: 'Run it' }], { mode: 'code', status: 'working' });
  await openSidePiper(server, { folder: { status: 'ready', path: folder }, rememberedCode: conversation.id, asked: [conversation.id] });
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  const call: ToolCallEvent = { type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), tool: 'run_command', args: { command: nodeRuns('mark.cjs') } };
  server.waitingCalls = [call];
  server.push(call);
  await until(() => card() !== null);
  const seen = fakeVsCode.told.findLast((message) => message.type === 'seeing');
  const id = seen?.type === 'seeing' ? seen.approvalId : null;
  // Long enough for the card to take an answer. The clock that it looks at is not stopped.
  const readAt = performance.now() + 600;
  await until(() => performance.now() >= readAt);

  server.dropStreams();
  await until(() => allow().getAttribute('aria-disabled') === 'true');
  fireEvent.click(allow(), { detail: 1 });
  // As a message that left the panel just before the connection was lost.
  fakeVsCode.deliver?.({ type: 'answerApproval', id: id ?? '', isAllowed: true });
  await settle();
  expect(await timesRun(folder)).toBe(0);
  expect(card()?.textContent).toContain('You can answer once SidePiper is connected again.');

  while (server.streams === 0) {
    await vi.advanceTimersByTimeAsync(500);
    await settle();
  }
  await until(() => allow().getAttribute('aria-disabled') === 'false');
  fireEvent.click(allow(), { detail: 1 });
  const result = await server.next('POST', '/v1/tool-results');
  result.answer(200, {});
  expect(await timesRun(folder)).toBe(1);
});
