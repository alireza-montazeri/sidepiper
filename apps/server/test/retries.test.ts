import type { ServerEvent, SessionSummary } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { Client } from './support/client';
import { startChat } from './support/startChat';

/** How the conversation's retry state went, one value for each change the events told. */
function retriesTold(events: readonly ServerEvent[]): (SessionSummary['retry'] | null)[] {
  const told = events.flatMap((event) => (event.type === 'session' ? [event.session.retry ?? null] : []));
  return told.filter((retry, index) => index === 0 || JSON.stringify(retry) !== JSON.stringify(told[index - 1]));
}

test('while Claude tries to reach Anthropic again, the conversation says which try it is, until the text comes', async () => {
  const { client, claude } = await startChat({ reply: ['retry', 'retry', 'hold', { write: 'Here it is.' }] });
  const id = await client.start();
  await client.say(id, 'Hi');
  await claude.holding();

  expect((await client.load(id)).session.retry).toEqual({ attempt: 2, of: 10 });
  await claude.goOn();
  await client.ended(id);

  expect(retriesTold(client.heard(id))).toEqual([null, { attempt: 1, of: 10 }, { attempt: 2, of: 10 }, null]);
  expect((await client.load(id)).session).not.toHaveProperty('retry');
});

test('retries that end in a failure leave no retry state behind', async () => {
  const { client } = await startChat({ reply: [{ fail: 'busy' }] });
  const id = await client.start();
  await client.say(id, 'Hi');
  await client.ended(id);

  expect(retriesTold(client.heard(id)).at(-2)).toEqual({ attempt: 10, of: 10 });
  expect(retriesTold(client.heard(id)).at(-1)).toBeNull();
});

test('a client that connects during the retries hears which try it is, and a Stop or a restart ends the retries', async () => {
  const chat = await startChat({ reply: ['retry', 'retry', 'retry', 'hold'] });
  const id = await chat.client.start();
  await chat.client.say(id, 'Hi');
  await chat.claude.holding();

  const later = await Client.connect(chat.server);
  expect(later.listed.find((session) => session.id === id)?.retry).toEqual({ attempt: 3, of: 10 });
  await chat.client.stop(id);
  expect((await chat.client.load(id)).session).not.toHaveProperty('retry');

  await chat.imitate({ reply: ['retry', 'hold'] });
  await chat.client.say(id, 'Again');
  await chat.claude.holding();
  const { client } = await chat.restartAfterCrash();
  expect((await client.load(id)).session).toMatchObject({ status: 'idle', lastRequest: 'failed' });
  expect((await client.load(id)).session).not.toHaveProperty('retry');
});
