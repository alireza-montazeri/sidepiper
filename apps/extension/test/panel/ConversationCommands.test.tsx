// @vitest-environment jsdom
import './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolResult } from '@sidepiper/protocol';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { temporaryFolder } from '../workspace/support/project';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const card = () => screen.queryByRole('region', { name: /^Claude wants/ });
/** Longer than a card needs before it takes an answer. */
const read = () => new Promise((resolve) => setTimeout(resolve, 600));

/** A Code conversation in which the user has asked for something. */
async function working() {
  const user = userEvent.setup();
  const folder = await temporaryFolder();
  const server = await startScriptedServer();
  const conversation = server.conversation([{ kind: 'user', text: 'Hello' }], { mode: 'code' });
  await openSidePiper(server, { folder: { status: 'ready', path: folder }, rememberedCode: conversation.id });
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  await user.type(messageBox(), 'Run the tests.{Enter}');
  const sent = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  conversation.begin('Run the tests.');
  sent.answer(200, { session: conversation.summary });
  await until(() => messageBox().value === '');
  const use = async (tool: string, args: object) => {
    server.push({ type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), tool, args });
    const result = await server.next('POST', '/v1/tool-results');
    result.answer(200, {});
    return result.body as ToolResult;
  };
  return { user, folder, server, use };
}

test('a command shows in full on the card, runs only after a yes, and "for this conversation" lets exactly it run again without a card', async () => {
  const { user, folder, use } = await working();
  // The same in the shell of Windows and of Linux and macOS.
  const command = 'echo ran> ran.txt';

  const first = use('run_command', { command });
  await until(() => card() !== null);
  expect(within(card() ?? document.body).getByText((_, element) => element?.tagName === 'BDO').textContent).toBe(command);
  expect(screen.getByRole('status', { name: 'Question' }).textContent).toContain(command);
  expect(existsSync(join(folder, 'ran.txt'))).toBe(false);
  await read();
  await user.click(screen.getByRole('button', { name: 'Allow for this conversation' }));

  expect(await first).toMatchObject({ isError: false, text: expect.stringMatching(/^It finished with exit code 0/) as string });
  expect(existsSync(join(folder, 'ran.txt'))).toBe(true);
  await rm(join(folder, 'ran.txt'));
  expect(await use('run_command', { command })).toMatchObject({ isError: false });
  expect(card()).toBeNull();
  expect(existsSync(join(folder, 'ran.txt'))).toBe(true);
}, 30_000);
