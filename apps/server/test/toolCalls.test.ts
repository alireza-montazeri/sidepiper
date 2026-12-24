import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { settle, until } from '../../../test/support/clock';
import { captureOutput } from './support/captureOutput';
import { Client } from './support/client';
import { startChat } from './support/startChat';
import { callDirectly, never, toolAccessOf, toolFileOf } from './support/toolServer';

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

test('a result that says its call was interrupted reaches Claude as it is, and its step says the call was cut off', async () => {
  const { client, claude } = await startChat({ reply: [{ call: { tool: 'run_command', args: { command: 'npm test' } } }, { write: 'I will ask.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Run the tests');
  const [call = never()] = await client.calls(1);

  const text = 'VS Code closed while this ran, which ended it. Its result is unknown.';
  const answer = await client.ask('POST', '/v1/tool-results', { sessionId: id, callId: call.callId, text, isError: true, interrupted: true });
  await client.ended(id);

  expect(answer.status).toBe(200);
  expect((await claude.received()).map(({ text: received, isError }) => ({ text: received, isError }))).toEqual([{ text, isError: true }]);
  expect((await client.load(id)).history[1]).toEqual({ kind: 'step', tool: 'run_command', target: 'npm test', status: 'stopped', interrupted: true });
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
  const firstFile = await toolFileOf(claude, first);
  await claude.goOn();
  await client.ended(first);
  await client.say(first, 'Hello again', { model: 'opus' });
  await claude.holding();
  await until(() => !existsSync(firstFile));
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

  expect(await callDirectly(server, path, token, call('run_shell', { command: 'rm -rf /' }))).toEqual(refusedAs(/no tool called "run_shell"/));
  expect(await callDirectly(server, path, token, call('read_file', { path: 42 }))).toEqual(refusedAs(/arguments for read_file aren't right/));
  expect(client.toolCalls).toEqual([]);
  expect((await client.load(id)).history.some((item) => item.kind === 'step')).toBe(false);
});

test.each([
  ['write_file', { path: 'index.html', content: 'albatross' }, 'created', 'done'],
  ['edit_file', { path: 'index.html', old_text: 'albatross', new_text: 'pelican' }, 'changed', 'done'],
  ['delete_file', { path: 'index.html' }, 'deleted', 'done'],
  ['delete_file', { path: 'index.html' }, 'declined', 'failed'],
] as const)('a step with %s and %j that ended with "%s" says so in the history, and holds nothing of the file', async (tool, args, outcome, status) => {
  const printed = captureOutput();
  const { client, claude } = await startChat({ reply: [{ call: { tool, args } }, { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Go on.');
  const [call = never()] = await client.calls(1);

  expect(call).toMatchObject({ tool, args });
  expect(await client.answerCall(call, `What came of it.`, outcome === 'declined', outcome)).toBe(200);
  await client.ended(id);

  expect((await claude.received()).map(({ text, isError }) => ({ text, isError }))).toEqual([{ text: 'What came of it.', isError: outcome === 'declined' }]);
  const { history } = await client.load(id);
  expect(history[1]).toEqual({ kind: 'step', tool, target: 'index.html', status, outcome });
  expect(JSON.stringify(history)).not.toMatch(/albatross|pelican/);
  expect(printed()).not.toMatch(/albatross|pelican|index\.html/);
});

test.each([
  ['run_command', { command: 'npm install --yes' }, 'npm install --yes', false, 'done'],
  ['run_command', { command: 'npm test', timeout_seconds: 60 }, 'npm test', true, 'failed'],
  ['start_app', { command: 'npm run dev' }, 'npm run dev', false, 'done'],
  ['read_app_output', { app_id: 'app-1' }, 'app-1', false, 'done'],
  ['stop_app', { app_id: 'app-1' }, 'app-1', false, 'done'],
  ['check_url', { url: 'http://localhost:5173/' }, 'http://localhost:5173/', false, 'done'],
] as const)('a step with %s names %j and how it ended, never what it printed', async (tool, args, target, isError, status) => {
  const printed = captureOutput();
  const { client, claude } = await startChat({ reply: [{ call: { tool, args } }, { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Go on.');
  const [call = never()] = await client.calls(1);

  expect(call).toMatchObject({ tool, args });
  expect(await client.answerCall(call, 'It printed albatross.', isError)).toBe(200);
  await client.ended(id);

  expect((await claude.received()).map(({ text }) => text)).toEqual(['It printed albatross.']);
  const { history } = await client.load(id);
  expect(history[1]).toEqual({ kind: 'step', tool, target, status });
  expect(JSON.stringify(history)).not.toMatch(/albatross/);
  expect(printed()).not.toMatch(/albatross|npm|localhost|app-1/);
});

test('tools that change something are carried out one after another, and those that only read may go together', async () => {
  const change = (path: string) => ({ tool: 'write_file', args: { path, content: '' } });
  const look = (path: string) => ({ tool: 'read_file', args: { path } });
  const { client, claude } = await startChat({ reply: [{ calls: [look('a.txt'), look('b.txt'), change('c.txt'), change('d.txt')] }, { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Go on.');
  const paths = () => client.toolCalls.map(({ args }) => (args as { path: string }).path);

  const together = await client.calls(2);
  await settle();
  expect(paths().sort()).toEqual(['a.txt', 'b.txt']);
  for (const call of together) await client.answerCall(call, 'Done.');
  const [, , first = never()] = await client.calls(3);
  await settle();
  expect(paths().slice(2)).toEqual(['c.txt']);
  await client.answerCall(first, 'Done.');
  const [, , , second = never()] = await client.calls(4);
  expect(paths().slice(2)).toEqual(['c.txt', 'd.txt']);
  await client.answerCall(second, 'Done.');
  await client.ended(id);
  expect(await claude.received()).toHaveLength(4);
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

const refusedAs = (text: RegExp) => ({ status: 200, answer: { jsonrpc: '2.0', id: 3, result: { isError: true, content: [{ type: 'text', text: expect.stringMatching(text) as string }] } } });

test('Claude uses the tools for apps and commands, and after a no it asks the user what to do instead', async () => {
  const install = { tool: 'run_command', args: { command: 'npm install', timeout_seconds: 300 } };
  const reply = [
    { call: { tool: 'start_app', args: { command: 'node server.js' } } },
    { call: { tool: 'read_app_output', args: { app_id: 'app-1' } } },
    { call: { tool: 'check_url', args: { url: 'http://localhost:3000/' } } },
    { call: { tool: 'stop_app', args: { app_id: 'app-1' } } },
    { call: install, whenRefused: 'You said no to installing packages. What would you like me to do instead?' },
    { write: 'Installed.' },
  ];
  const { client, claude } = await startChat({ reply });
  const id = await client.start(CODE);

  await client.say(id, 'Run the site.');
  const answers = [
    ['Started app-1. It listens at http://localhost:3000/.', false],
    ['app-1 runs and listens at http://localhost:3000/.', false],
    ['Status 200 (OK), text/html.', false],
    ['Stopped app-1, with everything it started.', false],
    ["The user said no to this, so it didn't run. That is final: don't try it again, and don't do the same in another way. Ask the user what they would prefer.", true],
  ] as const;
  for (const [index, [text, isError]] of answers.entries()) {
    const call = (await client.calls(index + 1)).at(-1) ?? never();
    expect(await client.answerCall(call, text, isError, isError ? 'declined' : undefined)).toBe(200);
  }
  await client.ended(id);

  expect((await claude.received()).map(({ tool }) => tool)).toEqual(['start_app', 'read_app_output', 'check_url', 'stop_app', 'run_command']);
  const { history } = await client.load(id);
  expect(history).toEqual([
    { kind: 'user', text: 'Run the site.' },
    { kind: 'step', tool: 'start_app', target: 'node server.js', status: 'done' },
    { kind: 'step', tool: 'read_app_output', target: 'app-1', status: 'done' },
    { kind: 'step', tool: 'check_url', target: 'http://localhost:3000/', status: 'done' },
    { kind: 'step', tool: 'stop_app', target: 'app-1', status: 'done' },
    { kind: 'step', tool: 'run_command', target: 'npm install', status: 'failed', outcome: 'declined' },
    { kind: 'assistant', text: 'You said no to installing packages. What would you like me to do instead?' },
  ]);
});

test("a command whose program isn't installed keeps the program in its step, also after a restart, and an unknown one is refused", async () => {
  const reply = [{ call: { tool: 'run_command', args: { command: 'npm test' } } }, { write: 'Please install Node.js.' }];
  const chat = await startChat({ reply });
  const { client } = chat;
  const id = await client.start(CODE);

  await client.say(id, 'Run the tests.');
  const call = (await client.calls(1)).at(-1) ?? never();
  const result = { sessionId: call.sessionId, callId: call.callId, text: "npm isn't installed on the user's computer.", isError: true };
  expect((await client.ask('POST', '/v1/tool-results', { ...result, missingProgram: 'cargo' })).status).toBe(400);
  expect((await client.ask('POST', '/v1/tool-results', { ...result, missingProgram: 'npm' })).status).toBe(200);
  await client.ended(id);

  const step = { kind: 'step', tool: 'run_command', target: 'npm test', status: 'failed', missingProgram: 'npm' };
  expect((await client.load(id)).history[1]).toEqual(step);
  const again = await chat.restart();
  expect((await again.client.load(id)).history[1]).toEqual(step);
});

describe('steps in one request', () => {
  const read = (path: string) => ({ call: { tool: 'read_file', args: { path } } });

  /** Answers every call that reaches the computer, until the request has ended. */
  async function answerAll(client: Client, id: string, count = 1): Promise<void> {
    let answered = 0;
    while (client.heard(id).filter((event) => event.type === 'session' && event.session.status === 'idle' && event.session.lastRequest !== 'none').length < count) {
      const waiting = client.toolCalls.slice(answered);
      for (const call of waiting) await client.answerCall(call, 'Read.');
      answered += waiting.length;
      await settle();
    }
  }

  test('a request may take as many steps as the limit allows', async () => {
    const { client } = await startChat({ reply: [read('a'), read('b'), read('c'), { write: 'Done.' }] }, { steps: 3 });
    const id = await client.start(CODE);

    await client.say(id, 'Read them');
    await answerAll(client, id);

    expect(client.toolCalls).toHaveLength(3);
    expect((await client.load(id)).session.lastRequest).toBe('completed');
  });

  test('one step more stops Claude, the user reads that they can say "go on", and then Claude carries on with what it knew', async () => {
    const { client, claude, imitate } = await startChat({ reply: [read('a'), read('b'), read('c'), read('d'), { write: 'Done.' }] }, { steps: 3 });
    const id = await client.start(CODE);

    await client.say(id, 'Read them');
    await answerAll(client, id);

    expect(client.toolCalls.map(({ args }) => args)).toEqual([{ path: 'a' }, { path: 'b' }, { path: 'c' }]);
    expect((await claude.received()).at(-1)).toMatchObject({ args: { path: 'd' }, isError: true, text: expect.stringMatching(/3 steps.*stop/is) as string });
    const { session, history } = await client.load(id);
    expect(session.lastRequest).toBe('failed');
    expect(history.at(-1)).toEqual({
      kind: 'error',
      text: expect.stringMatching(/^Claude was stopped after 3 steps for one message.*say "go on"/s) as string,
      actor: 'user',
      cause: 'tooManySteps',
    });
    expect(history.filter((item) => item.kind === 'step')).toHaveLength(3);

    await imitate({ reply: [read('d'), { write: 'Done.' }] });
    await client.say(id, 'go on');
    await answerAll(client, id, 2);
    expect((await client.load(id)).session.lastRequest).toBe('completed');
    expect((await claude.asked()).at(-1)?.known.join('\n')).toContain('call: read_file {"path":"c"}');
  });
});
