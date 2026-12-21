import { expect, test } from 'vitest';
import { settle, until } from '../../../test/support/clock';
import { captureOutput } from './support/captureOutput';
import { Client } from './support/client';
import { startChat } from './support/startChat';
import { callDirectly, never, toolAccessOf } from './support/toolServer';

const CODE = { mode: 'code', env: { system: 'linux' } };
const READ = { call: { tool: 'read_file', args: { path: 'index.html' } } };

test('after a reconnect, hello lists the waiting call and it comes again once, and its result still counts', async () => {
  const { client, server, claude } = await startChat({ reply: [READ, { write: 'Done.' }] });
  const otherProject = await Client.connect(server, 'project-two');
  const id = await client.start(CODE);
  await client.say(id, 'Hello');
  const [call] = await client.calls(1);

  const again = await Client.connect(server);
  const [resent] = await again.calls(1);
  await settle();

  expect(again.unansweredCallIds).toEqual([call?.callId]);
  expect(again.toolCalls).toHaveLength(1);
  expect(resent).toEqual(call);
  expect((await Client.connect(server, 'project-two')).unansweredCallIds).toEqual([]);
  expect(otherProject.toolCalls).toEqual([]);
  expect(await again.answerCall(resent ?? never(), '1\t<h1>Photos</h1>')).toBe(200);
  await client.ended(id);
  expect((await claude.received()).map(({ text }) => text)).toEqual(['1\t<h1>Photos</h1>']);
});

test('a crash of Claude during a call ends the call, and the user reads what to do', async () => {
  const { client, claude } = await startChat({ reply: [READ, { write: 'Never written.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Hello');
  const [call = never()] = await client.calls(1);
  captureOutput();

  for (const { pid } of await claude.calls()) process.kill(pid);
  await client.ended(id);
  await settle();

  expect(client.toolCancels).toEqual([{ type: 'tool_cancel', sessionId: id, callId: call.callId }]);
  expect((await client.load(id)).history).toEqual([
    { kind: 'user', text: 'Hello' },
    { kind: 'step', tool: 'read_file', target: 'index.html', status: 'stopped' },
    { kind: 'error', text: expect.stringMatching(/stopped unexpectedly.*again/i) as string },
  ]);
  expect(await client.answerCall(call, 'too late')).toBe(404);
});

/** A call that Claude makes with a number of its own, while the reply holds. Its answer comes when the call ends. */
async function holdWithCalls(...requestIds: readonly number[]) {
  const { client, server, claude, ...chat } = await startChat({ reply: ['hold', { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Hello');
  await claude.holding();
  const { path, token } = await toolAccessOf(claude, id);
  const send = (message: object, signal?: AbortSignal) => callDirectly(server, path, token, { jsonrpc: '2.0', ...message }, signal);
  const call = (requestId: number, signal?: AbortSignal) =>
    send({ id: requestId, method: 'tools/call', params: { name: 'read_file', arguments: { path: `${String(requestId)}.txt` } } }, signal);
  const answers = new Map(requestIds.map((requestId) => [requestId, call(requestId)]));
  await client.calls(requestIds.length);
  const callOf = (requestId: number) => client.toolCalls.find(({ args }) => (args as { path: string }).path === `${String(requestId)}.txt`) ?? never();
  const statusOf = async (requestId: number) => {
    const step = (await client.load(id)).history.find((item) => item.kind === 'step' && item.target === `${String(requestId)}.txt`);
    return step?.kind === 'step' ? step.status : null;
  };
  return { ...chat, client, claude, id, send, call, answers, callOf, statusOf };
}

test('a cancel message ends only the call it names, and ending a call twice changes nothing', async () => {
  const { client, id, send, answers, callOf, statusOf } = await holdWithCalls(11, 12);
  const cancel = () => send({ method: 'notifications/cancelled', params: { requestId: 11 } });

  expect(await cancel()).toEqual({ status: 202, answer: undefined });
  await answers.get(11);
  expect(await cancel()).toEqual({ status: 202, answer: undefined });
  expect(await client.answerCall(callOf(11), 'too late')).toBe(404);
  await settle();

  expect(client.toolCancels).toEqual([{ type: 'tool_cancel', sessionId: id, callId: callOf(11).callId }]);
  expect([await statusOf(11), await statusOf(12)]).toEqual(['stopped', 'running']);
  expect(await client.answerCall(callOf(12), 'still counts')).toBe(200);
  expect(await answers.get(12)).toMatchObject({ answer: { result: { content: [{ text: 'still counts' }], isError: false } } });
});

test('a connection that Claude drops ends its call', async () => {
  const { client, id, call, callOf, statusOf } = await holdWithCalls();
  const connection = new AbortController();
  const answer = call(13, connection.signal);
  await client.calls(1);

  connection.abort();
  await expect(answer).rejects.toThrow();
  await until(() => client.toolCancels.length > 0);

  expect(client.toolCancels).toEqual([{ type: 'tool_cancel', sessionId: id, callId: callOf(13).callId }]);
  expect(await statusOf(13)).toBe('stopped');
  expect(await client.answerCall(callOf(13), 'too late')).toBe(404);
});

test('stopping ends a waiting call: its step shows it stopped, the computer is told once, and a late result changes nothing', async () => {
  const { client, claude } = await startChat({ reply: [READ, { write: 'Never written.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Hello');
  const [call = never()] = await client.calls(1);

  await client.stop(id);
  await until(() => client.toolCancels.length > 0);
  await settle();

  expect(client.toolCancels).toEqual([{ type: 'tool_cancel', sessionId: id, callId: call.callId }]);
  const { history } = await client.load(id);
  expect(history).toContainEqual({ kind: 'step', tool: 'read_file', target: 'index.html', status: 'stopped' });
  expect(await client.answerCall(call, 'too late')).toBe(404);
  expect(await client.load(id)).toMatchObject({ history });
  expect((await claude.received()).map(({ text }) => text)).toEqual(['[Request interrupted by user for tool use]']);
});

test('deleting the conversation ends its calls, and it stays deleted', async () => {
  const chat = await startChat({ reply: [READ, { write: 'Never written.' }] });
  const { client } = chat;
  const id = await client.start(CODE);
  await client.say(id, 'Hello');
  const [call = never()] = await client.calls(1);

  expect((await client.ask('DELETE', `/v1/sessions/${id}`)).status).toBe(200);
  await until(() => client.toolCancels.length > 0);

  expect(client.toolCancels).toEqual([{ type: 'tool_cancel', sessionId: id, callId: call.callId }]);
  expect(client.heard(id).at(-1)?.type).toBe('session_deleted');
  expect(await client.answerCall(call, 'too late')).toBe(404);
  expect((await chat.restart()).client.listed).toEqual([]);
});

test('a call that comes after the user stopped the reply is answered at once and never reaches the computer', async () => {
  const { client, id, call } = await holdWithCalls();
  await client.stop(id);

  expect(await call(14)).toMatchObject({ answer: { id: 14, result: { isError: true, content: [{ text: expect.stringMatching(/stopped/) as string }] } } });
  expect(client.toolCalls).toEqual([]);
});

test('a step that ran when the server lost its power shows as stopped afterwards', async () => {
  const chat = await startChat({ reply: [READ, { write: 'Never written.' }] });
  const id = await chat.client.start(CODE);
  await chat.client.say(id, 'Hello');
  await chat.client.calls(1);
  captureOutput();

  const { client } = await chat.restartAfterCrash();

  expect(client.unansweredCallIds).toEqual([]);
  expect((await client.load(id)).history.at(-1)).toEqual({ kind: 'step', tool: 'read_file', target: 'index.html', status: 'stopped' });
});
