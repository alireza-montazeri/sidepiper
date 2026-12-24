import { expect, test } from 'vitest';
import { Client } from './support/client';
import { startChat } from './support/startChat';
import { never } from './support/toolServer';

const CODE = { mode: 'code', env: { system: 'windows' } };
const run = (command: string) => ({ call: { tool: 'run_command', args: { command } } });
/** What one start of Claude was given for an option. */
const given = ({ args }: { readonly args: readonly string[] }, option: string) => (args.includes(option) ? args[args.indexOf(option) + 1] : undefined);

test('in Auto mode Claude Code checks what changes or runs something, and each call that passed says so', async () => {
  const { client, claude } = await startChat({ reply: [run('npm test'), { write: 'Done.' }] });
  const id = await client.start(CODE);

  await client.say(id, 'Run the tests', { autoMode: true });
  const [call = never()] = await client.calls(1);

  expect(call).toMatchObject({ tool: 'run_command', args: { command: 'npm test' }, checked: true });
  const [start = never()] = await claude.calls();
  expect(given(start, '--permission-mode')).toBe('auto');
  // A rule that allows a tool beforehand keeps the check from seeing it.
  expect(given(start, '--allowedTools')?.split(',').sort()).toEqual(
    ['WebSearch', 'mcp__sidepiper__check_url', 'mcp__sidepiper__list_files', 'mcp__sidepiper__read_app_output', 'mcp__sidepiper__read_file', 'mcp__sidepiper__search_text'].sort(),
  );
  const settings = JSON.parse(given(start, '--settings') ?? '') as object;
  expect(settings).toMatchObject({ permissions: { deny: ['Read'] }, autoMode: { environment: ['$defaults', expect.stringContaining("the user's own computer")] } });
  expect(await client.answerCall(call, 'All passed.')).toBe(200);
  await client.ended(id);
});

test('a call that only reads is not checked, and does not say that it was', async () => {
  const { client } = await startChat({ reply: [{ call: { tool: 'list_files', args: { path: '.' } } }, { write: 'Done.' }] });
  const id = await client.start(CODE);

  await client.say(id, 'Look around', { autoMode: true });
  const [call = never()] = await client.calls(1);

  expect(call).toMatchObject({ tool: 'list_files' });
  expect(call.checked).toBeUndefined();
});

test('without Auto mode no call says that it was checked, also right after a message in Auto mode', async () => {
  const { client, claude } = await startChat({ reply: [run('npm test'), { write: 'Done.' }] });
  const id = await client.start(CODE);
  for (const [index, choice] of [{ autoMode: true }, {}, { autoMode: false }].entries()) {
    await client.say(id, 'Run the tests', choice);
    const call = (await client.calls(index + 1))[index] ?? never();
    expect(call.checked).toBe(index === 0 ? true : undefined);
    await client.answerCall(call, 'All passed.');
    await client.ended(id, index + 1);
  }

  const starts = await claude.calls();
  expect(starts.map((start) => given(start, '--permission-mode'))).toEqual(['auto', undefined]);
  expect(given(starts[1] ?? never(), '--allowedTools')).toBe('WebSearch,mcp__sidepiper');
});

test('a call that is offered again after a reconnect still says that it was checked', async () => {
  const { client, server } = await startChat({ reply: [run('npm test'), { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Run the tests', { autoMode: true });
  const [call = never()] = await client.calls(1);

  const again = await Client.connect(server);

  expect((await again.calls(1))[0]).toEqual({ ...call, checked: true });
});

test('what the check stops never leaves the server, and shows as a step', async () => {
  const { client, claude } = await startChat({ checkStops: 'albatross', reply: [{ calls: [run('echo albatross').call, run('npm test').call] }, { write: 'One was stopped.' }] });
  const id = await client.start(CODE);

  await client.say(id, 'Go on', { autoMode: true });
  const [call = never()] = await client.calls(1);
  await client.answerCall(call, 'All passed.');
  await client.ended(id);

  expect(client.toolCalls.map(({ args }) => args)).toEqual([{ command: 'npm test' }]);
  expect((await client.load(id)).history.slice(1)).toEqual([
    { kind: 'step', tool: 'run_command', target: 'echo albatross', status: 'failed', blocked: true },
    { kind: 'step', tool: 'run_command', target: 'npm test', status: 'done' },
    { kind: 'assistant', text: 'One was stopped.' },
  ]);
  expect((await claude.received())[0]?.text).toMatch(/denied by the Claude Code auto mode classifier/);
});

test('something that is stopped again and again ends the request at the limit of steps', async () => {
  const { client } = await startChat({ checkStops: 'albatross', reply: [run('echo albatross'), run('echo albatross'), run('echo albatross'), { write: 'Never said.' }] }, { steps: 2 });
  const id = await client.start(CODE);

  await client.say(id, 'Go on', { autoMode: true });
  await client.ended(id);

  const { history } = await client.load(id);
  expect(history.filter(({ kind }) => kind === 'step')).toHaveLength(2);
  expect(history.at(-1)).toMatchObject({ kind: 'error', text: expect.stringContaining('2 steps') as string });
});

test.each(['says', 'hides'] as const)('if Claude Code has no Auto mode and %s so, Claude is stopped and the user reads what to choose', async (noAutoMode) => {
  const { client } = await startChat({ noAutoMode, reply: [run('npm test'), { write: 'Done.' }] });
  const id = await client.start(CODE);

  await client.say(id, 'Run the tests', { autoMode: true });
  await client.ended(id);

  expect(client.toolCalls).toEqual([]);
  expect((await client.load(id)).history.slice(1)).toEqual([
    { kind: 'error', text: expect.stringMatching(/Auto mode.*Choose Auto accept/is) as string, actor: 'user', cause: 'noAutoMode' },
  ]);
});

test('Auto mode is refused in a chat, where Claude has nothing to change', async () => {
  const { client, claude } = await startChat({});
  const id = await client.start();

  expect(await client.ask('POST', `/v1/sessions/${id}/messages`, { text: 'Hello', autoMode: true })).toMatchObject({ status: 400 });
  expect(await claude.calls()).toEqual([]);
});
