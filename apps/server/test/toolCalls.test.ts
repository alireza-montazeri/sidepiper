import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import type { FakeClaude } from '../../../test/fake-claude/createFakeClaude';
import { captureOutput } from './support/captureOutput';
import { Client } from './support/client';
import { send } from './support/send';
import { startChat } from './support/startChat';
import type { TestServer } from './support/testServer';

const CODE = { mode: 'code', env: { system: 'windows' } };

test('a call from Claude reaches only its own project, and the result reaches Claude', async () => {
  const { client, server, claude } = await startChat({ reply: [{ call: { tool: 'read_file', args: { path: 'index.html' } } }, { write: 'A photo site.' }] });
  const otherProject = await Client.connect(server, 'project-two');
  const id = await client.start(CODE);

  await client.say(id, 'What does this project do?');
  const [call] = await client.calls(1);

  expect(call).toMatchObject({ type: 'tool_call', sessionId: id, tool: 'read_file', args: { path: 'index.html' } });
  expect(await client.answerCall(call ?? never(), '1\t<h1>Photos</h1>')).toBe(200);
  await client.ended(id);
  expect(await claude.received()).toEqual([{ sessionId: id, tool: 'read_file', args: { path: 'index.html' }, text: '1\t<h1>Photos</h1>', isError: false }]);
  expect(otherProject.toolCalls).toEqual([]);
  const { history } = await client.load(id);
  expect(history).toEqual([
    { kind: 'user', text: 'What does this project do?' },
    { kind: 'step', tool: 'read_file', target: 'index.html', status: 'done' },
    { kind: 'assistant', text: 'A photo site.' },
  ]);
});

test('calls of two conversations at once can be answered in any order, and each result reaches only its own call', async () => {
  const reply = [{ calls: [{ tool: 'read_file', args: { path: 'a.txt' } }, { tool: 'search_text', args: { text: 'price' } }] }, { write: 'Done.' }];
  const { client, claude } = await startChat({ reply });
  const first = await client.start(CODE);
  const second = await client.start(CODE);

  await client.say(first, 'Look around.');
  await client.say(second, 'Look around.');
  const calls = await client.calls(4);
  const callOf = (sessionId: string, tool: string) => calls.find((call) => call.sessionId === sessionId && call.tool === tool) ?? never();

  expect(await client.answerCall({ ...callOf(first, 'read_file'), sessionId: second }, 'wrong conversation')).toBe(404);
  for (const [sessionId, tool] of [[second, 'search_text'], [first, 'search_text'], [second, 'read_file'], [first, 'read_file']] as const) {
    expect(await client.answerCall(callOf(sessionId, tool), `${tool} of ${sessionId}`)).toBe(200);
  }
  await client.ended(first);
  await client.ended(second);
  const received = (await claude.received()).map(({ sessionId, tool, text }) => ({ sessionId, tool, text }));
  expect(received).toHaveLength(4);
  for (const sessionId of [first, second]) {
    for (const tool of ['read_file', 'search_text']) expect(received).toContainEqual({ sessionId, tool, text: `${tool} of ${sessionId}` });
  }
});

test('a result from another project, or a second one for the same call, is refused and changes nothing', async () => {
  const { client, server, claude } = await startChat({ reply: [{ call: { tool: 'list_files', args: {} } }, { write: 'Done.' }] });
  const otherProject = await Client.connect(server, 'project-two');
  const id = await client.start(CODE);
  await client.say(id, 'What is in here?');
  const [call = never()] = await client.calls(1);

  expect(await otherProject.answerCall(call, 'from the wrong window')).toBe(404);
  expect((await client.load(id)).history.at(-1)).toEqual({ kind: 'step', tool: 'list_files', target: '', status: 'running' });
  expect(await client.answerCall(call, 'index.html')).toBe(200);
  await client.ended(id);
  const { history, rev } = await client.load(id);
  expect(await client.answerCall(call, 'index.html again')).toBe(404);
  expect(await client.load(id)).toMatchObject({ history, rev });
  expect((await claude.received()).map(({ text }) => text)).toEqual(['index.html']);
});

test('the tool server answers only the Claude that runs for that conversation now', async () => {
  const { client, server, claude } = await startChat({ reply: ['hold', { write: 'Done.' }] });
  const first = await client.start(CODE);
  const second = await client.start(CODE);
  await client.say(first, 'Hello');
  await client.say(second, 'Hello');
  await claude.holding(2);
  const [firstAccess, secondAccess] = [await toolAccessOf(claude, first), await toolAccessOf(claude, second)];
  const ask = async (path: string, token: string | null) =>
    (await callDirectly(server, path, token, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_files', arguments: {} } })).status;

  expect(await ask(firstAccess.path, null)).toBe(401);
  expect(await ask(firstAccess.path, 'not-the-token')).toBe(401);
  expect(await ask(firstAccess.path, secondAccess.token)).toBe(401);
  expect(await ask(secondAccess.path, firstAccess.token)).toBe(401);
  expect(await ask(`/mcp/${randomUUID()}`, firstAccess.token)).toBe(401);
  expect(await ask(firstAccess.path, server.key)).toBe(401);
  await claude.goOn();
  await client.ended(first);
  await client.say(first, 'Hello again', 'opus');
  await claude.holding();
  expect(await ask(firstAccess.path, firstAccess.token)).toBe(401);
  expect(client.toolCalls).toEqual([]);
  expect((await client.load(first)).history.some((item) => item.kind === 'step')).toBe(false);
  // The current token opens it, so the refusals above weren't for another reason.
  const current = await toolAccessOf(claude, first);
  expect(await callDirectly(server, current.path, current.token, { jsonrpc: '2.0', id: 1, method: 'ping' })).toEqual({ status: 200, answer: { jsonrpc: '2.0', id: 1, result: {} } });
});

test('a call for a tool that isn\'t offered, or with arguments that don\'t fit, is answered at once and never reaches the computer', async () => {
  const { client, server, claude } = await startChat({ reply: ['hold', { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Hello');
  await claude.holding();
  const { path, token } = await toolAccessOf(claude, id);
  const call = (name: string, args: object) => ({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } });

  expect(await callDirectly(server, path, token, call('run_command', { command: 'rm -rf /' }))).toEqual(refusedAs(/no tool called "run_command"/));
  expect(await callDirectly(server, path, token, call('read_file', { path: 42 }))).toEqual(refusedAs(/arguments for read_file aren't right/));
  expect(client.toolCalls).toEqual([]);
  expect((await client.load(id)).history.some((item) => item.kind === 'step')).toBe(false);
});

test('what Claude asks for and what it gets back reach neither the server\'s log nor the history', async () => {
  const printed = captureOutput();
  const { client, claude } = await startChat({ reply: [{ call: { tool: 'read_file', args: { path: 'plans/pelican.txt' } } }, { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Read the plan.');
  const [call = never()] = await client.calls(1);
  await client.answerCall(call, '1\tThe marker word is albatross.');
  await client.ended(id);

  expect((await claude.received()).map(({ text }) => text)).toEqual(['1\tThe marker word is albatross.']);
  expect(printed()).not.toMatch(/pelican|albatross/);
  expect(JSON.stringify(await client.load(id))).not.toContain('albatross');
});

/** Where the latest start of Claude for this conversation reaches its tools, and with which token, from the file it was given. */
async function toolAccessOf(claude: FakeClaude, sessionId: string): Promise<{ path: string; token: string }> {
  const starts = (await claude.calls()).filter(({ args }) => args.includes(sessionId) && args.includes('--mcp-config'));
  const args = starts.at(-1)?.args ?? never();
  const config = JSON.parse(await readFile(args[args.indexOf('--mcp-config') + 1] ?? never(), 'utf8')) as {
    mcpServers: Record<string, { url: string; headers: { Authorization: string } }>;
  };
  const entry = config.mcpServers.sidepiper ?? never();
  return { path: new URL(entry.url).pathname, token: entry.headers.Authorization.replace('Bearer ', '') };
}

/** As Claude Code sends a message to its tool server. */
async function callDirectly(server: TestServer, path: string, token: string | null, message: object): Promise<{ status: number | undefined; answer: unknown }> {
  const headers = { 'Content-Type': 'application/json', ...(token !== null && { Authorization: `Bearer ${token}` }) };
  const { status, body } = await send(server.url, path, { method: 'POST', headers, body: Buffer.from(JSON.stringify(message)) });
  return { status, answer: body === '' ? undefined : (JSON.parse(body) as unknown) };
}

const refusedAs = (text: RegExp) => ({ status: 200, answer: { jsonrpc: '2.0', id: 3, result: { isError: true, content: [{ type: 'text', text: expect.stringMatching(text) as string }] } } });

function never(): never {
  throw new Error('Expected a value.');
}
