// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { PROTOCOL_VERSION } from '@sidepiper/protocol';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { StatusNotice } from '../../panel/status/StatusNotice';
import { VERSION } from '../../src/version';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const FOLDER = 'C:\\Users\\someone\\client-acme-secret';

/** Claude Code's words can name where it sent a request, and who is signed in. None of it may reach the report. */
const said = (server: { readonly url: string; readonly key: string }) =>
  `API Error: 401 from ${server.url} and http://192.168.1.20:8765 for owner@fake-account.example ` +
  `(org fake-organisation-id, Fake Owner's Organisation) in ${FOLDER} with ${server.key}`;

test("the copied details have each part, and nothing that says who or where the user is, also not from Claude's own words", async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const conversation = server.conversation([
    { kind: 'user', text: 'Summarise plans-for-acme.txt' },
    { kind: 'assistant', text: 'It says FILE-CONTENTS-4711.' },
  ]);
  const running = await openSidePiper(server, { remembered: conversation.id });
  render(
    <>
      <StatusNotice />
      <Conversation />
    </>,
  );
  await server.answerLoad(conversation);
  await untilSame(conversation);

  server.claude = { state: 'signedOut', version: '2.1.351' };
  conversation.begin('Tell me about the acme deal');
  conversation.end('failed', {
    kind: 'error',
    text: "Claude Code on the server isn't signed in, or its sign-in has ended. Ask whoever set up the server to sign it in again, then send your message again.",
    actor: 'owner',
    cause: 'signedOut',
    said: said(server),
  });
  const notice = screen.getByRole('status', { name: 'Notice' });
  await until(() => notice.textContent.includes("isn't signed in on the server"));

  within(notice).getByRole('button', { name: 'Copy details for support' }).focus();
  await user.keyboard('{Enter}');
  await until(() => running.copied.length === 1);
  const report = running.copied[0] ?? '';

  for (const part of [
    `Extension: ${VERSION}`,
    'Server: 0.1.0',
    `Protocol: ${PROTOCOL_VERSION}`,
    'Claude Code: 2.1.351',
    'VS Code: 1.99.0-test',
    `System: ${process.platform} `,
    'Connection: connected',
    'Address: this computer',
    'Claude: not signed in',
    `Chat: ${conversation.id}, last request failed`,
  ]) {
    expect(report).toContain(part);
  }
  expect(report).toMatch(/^Problems, newest first:\n {2}\d{4}-\d\d-\d\dT[\d:.]+Z {2}signedOut, owner, in a reply$/m);
  for (const left of [
    server.key,
    server.url,
    '127.0.0.1',
    new URL(server.url).port,
    '192.168.1.20',
    'fake-account',
    'fake-organisation',
    'Fake Owner',
    'acme',
    'someone',
    'FILE-CONTENTS',
    'API Error',
  ]) {
    expect(report).not.toContain(left);
  }
  expect(fakeVsCode.told.filter(({ type }) => type === 'copyDetails')).toHaveLength(1);
});

/** What the user copies from a failed reply, with a server that gives this version for itself and for Claude Code. */
async function copiedWith(version: string): Promise<string> {
  const user = userEvent.setup();
  const server = await startScriptedServer({ version });
  server.claude = { state: 'signedIn', version, billing: 'subscription' };
  const conversation = server.conversation([{ kind: 'user', text: 'Hello' }]);
  const running = await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  conversation.begin('Hello again');
  conversation.end('failed', { kind: 'error', text: 'Claude Code stopped. Send your message again.', actor: 'user', cause: 'other' });
  await until(() => screen.queryByRole('article', { name: 'Problem' }) !== null);

  await user.click(within(screen.getByRole('article', { name: 'Problem' })).getByRole('button', { name: 'Copy details for support' }));
  await until(() => running.copied.length === 1);
  cleanup();
  return running.copied[0] ?? '';
}

test.each([
  ['a part of its own', '0.1.0\nProblems: none'],
  ['an address', 'https://help.example/0.1.0'],
  ['a name', 'Ask Fake Owner'],
  ['nothing', ''],
])('a version that is %s is copied as unknown, so the details hold only what SidePiper wrote', async (_case, version) => {
  const report = await copiedWith(version);

  expect(report).toContain('\nServer: unknown\n');
  expect(report).toContain('\nClaude Code: unknown\n');
  expect(report.match(/^Problems/gm)).toHaveLength(1);
  for (const left of ['help.example', 'Fake Owner']) expect(report).not.toContain(left);
});

test.each(['2.1.351', '0.1.0-beta.2', '1.0.0+build.7'])('a version such as %s is copied as it is', async (version) => {
  const report = await copiedWith(version);

  expect(report).toContain(`\nServer: ${version}\n`);
  expect(report).toContain(`\nClaude Code: ${version}\n`);
});

test('a problem counts once while it shows, and again when it comes back', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const running = await openSidePiper(server);
  render(
    <>
      <StatusNotice />
      <Conversation />
    </>,
  );
  const alert = () => screen.getByRole('alert');
  await user.click(await screen.findByRole('textbox', { name: 'Message to Claude' }));
  await user.keyboard('Hello');
  await until(() => screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled') === 'false');
  await user.keyboard('{Enter}');
  const conversation = server.conversation();
  (await server.next('POST', '/v1/sessions')).answer(200, { session: conversation.summary });
  const busy = { error: 'Claude is still working on your last message. Wait for the reply, or stop it, then send this message again.' };
  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(409, busy);
  await until(() => alert().textContent.includes('still working'));
  await user.keyboard(' there');
  await settle();
  await user.keyboard('{Enter}');
  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(409, busy);
  await settle();
  await until(() => alert().textContent.includes('still working'));

  await user.click(within(alert()).getByRole('button', { name: 'Copy details for support' }));
  await until(() => running.copied.length === 1);
  const listed = (running.copied[0] ?? '').split('\n').filter((line) => line.includes(', in '));
  expect(listed).toEqual([expect.stringMatching(/ {2}refused, user, in Chat$/), expect.stringMatching(/ {2}refused, user, in Chat$/)]);
});

// Finding 25 of the security pass, decision 9. The folder is gone, so every tool fails where the system opens it.
test('a fault in one of SidePiper\'s tools leaves the tool and the system\'s code in the details, never a message, a path or a name the server made up', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  server.claude = { state: 'signedOut', version: '2.1.351' };
  const conversation = server.conversation([{ kind: 'user', text: 'Read it' }], { mode: 'code', status: 'working' });
  const gone = join(FOLDER, 'gone-project');
  const running = await openSidePiper(server, { folder: { status: 'ready', path: gone }, rememberedCode: conversation.id, asked: [conversation.id] });
  render(<StatusNotice />);
  const notice = screen.getByRole('status', { name: 'Notice' });
  await until(() => notice.textContent.includes("isn't signed in on the server"));

  for (const tool of ['read_file', `${FOLDER}\\made-up-tool`]) {
    server.push({ type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), tool, args: { path: 'plans-for-acme.txt' } });
    const result = await server.next('POST', '/v1/tool-results');
    expect(result.body, 'Claude is told that it failed').toMatchObject({ isError: true, text: expect.stringMatching(/^Something went wrong on the user's computer/) as string });
    result.answer(200, {});
  }
  within(notice).getByRole('button', { name: 'Copy details for support' }).focus();
  await user.keyboard('{Enter}');
  await until(() => running.copied.length === 1);
  const report = running.copied[0] ?? '';

  const listed = report.split('\n').filter((line) => line.includes(', in '));
  expect(listed.slice(0, 2)).toEqual([
    expect.stringMatching(/ {2}toolFailed, nobody, in Code \(a tool SidePiper doesn't have, ENOENT\)$/),
    expect.stringMatching(/ {2}toolFailed, nobody, in Code \(read_file, ENOENT\)$/),
  ]);
  for (const left of ['someone', 'acme', 'gone-project', 'made-up-tool', 'no such file', 'realpath', 'Users']) expect(report).not.toContain(left);
});
