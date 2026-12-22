import { onTestFinished, expect, test } from 'vitest';
import { settle, until } from '../../../test/support/clock';
import { startRelay } from '../../../test/support/relay';
import { Client } from './support/client';
import { startChat, type Chat } from './support/startChat';
import { never } from './support/toolServer';

const CODE = { mode: 'code', env: { system: 'linux' } };
const READ = { call: { tool: 'read_file', args: { path: 'index.html' } } };

/** The chat's server, reached through a relay that can drop the connection. */
async function throughRelay(chat: Chat) {
  const relay = await startRelay(chat.server.url);
  onTestFinished(() => relay.close());
  const access = { url: relay.url, key: chat.server.key };
  return { relay, connect: (project?: string) => Client.connect(access, project) };
}

/** Waits until Claude has asked for this many steps in the conversation. */
async function untilSteps(client: Client, id: string, count: number): Promise<void> {
  await until(async () => (await client.load(id)).history.filter(({ kind }) => kind === 'step').length >= count);
}

test('a call made while the connection is down comes right after the next hello, once, and is not offered again after its result', async () => {
  const chat = await startChat({ reply: [READ, { write: 'Done.' }] });
  const { relay, connect } = await throughRelay(chat);
  const client = await connect();
  const id = await client.start(CODE);
  relay.cut();
  await client.say(id, 'Hello');
  await untilSteps(client, id, 1);

  const again = await connect();
  const [call = never()] = await again.calls(1);
  await settle();
  expect(again.unansweredCallIds).toEqual([call.callId]);
  expect(again.toolCalls).toEqual([call]);
  expect(client.toolCalls, 'nothing reached the connection that dropped').toEqual([]);

  expect(await again.answerCall(call, '1\t<h1>Photos</h1>')).toBe(200);
  await again.ended(id);
  relay.cut();
  const third = await connect();
  await settle();
  expect(third.unansweredCallIds).toEqual([]);
  expect(third.toolCalls).toEqual([]);
  expect((await chat.claude.received()).map(({ text }) => text)).toEqual(['1\t<h1>Photos</h1>']);
});

test('calls of several conversations come after hello in the order Claude made them, and only to their own project', async () => {
  const chat = await startChat({ reply: [READ, { write: 'Done.' }] });
  const { relay, connect } = await throughRelay(chat);
  const client = await connect();
  const other = await connect('project-two');
  const older = await client.start(CODE);
  const newer = await client.start(CODE);
  const elsewhere = await other.start(CODE);
  await client.say(newer, 'First');
  await client.calls(1);
  await other.say(elsewhere, 'Meanwhile');
  await other.calls(1);
  await client.say(older, 'Second');
  const made = await client.calls(2);
  relay.cut();

  const again = await connect();
  await again.calls(2);
  await settle();
  expect(made.map(({ sessionId }) => sessionId)).toEqual([newer, older]);
  expect(again.unansweredCallIds).toEqual(made.map(({ callId }) => callId));
  expect(again.toolCalls).toEqual(made);
});
