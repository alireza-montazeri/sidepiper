import { expect, test, vi } from 'vitest';
import { controlClock, settle } from '../../../test/support/clock';
import { startChat, type Conversation } from './support/startChat';

test('a reply that is stopped keeps what was written, and Claude remembers it', async () => {
  const { claude, client, imitate } = await startChat({ reply: [{ write: 'One ' }, { write: 'two ' }, 'hold', { write: 'three' }] });
  const id = await client.start();
  await client.say(id, 'Count');
  await client.written(id, 'One two ');

  await client.stop(id);
  await imitate({});
  await client.say(id, 'Go on');
  await client.ended(id, 2);

  expect((await client.load(id)).history).toEqual([
    { kind: 'user', text: 'Count' },
    { kind: 'assistant', text: 'One two ' },
    { kind: 'note', text: 'Stopped.' },
    { kind: 'user', text: 'Go on' },
    { kind: 'assistant', text: 'Hello from Claude.' },
  ]);
  expect((await claude.asked()).at(-1)?.known).toEqual([
    'user: \nCount',
    'assistant: One two ',
    'user: [Request interrupted by user]',
    'user: \nGo on',
  ]);
});

test('a reply can be stopped before Claude has even started', async () => {
  const { claude, client, imitate } = await startChat({ start: 'slow', reply: ['hold', { write: 'One' }] });
  const id = await client.start();
  await client.say(id, 'Count');
  await claude.holding();

  const stopping = client.stop(id);
  await settle();
  await claude.goOn();
  await stopping;
  await imitate({});
  await client.say(id, 'Go on');
  await client.ended(id, 2);

  expect((await client.load(id)).history.map(({ kind }) => kind)).toEqual(['user', 'note', 'user', 'assistant']);
  expect((await claude.asked()).at(-1)?.known).toEqual(['user: \nCount', 'user: [Request interrupted by user]', 'user: \nGo on']);
});

test.each<[string, Conversation]>([
  ['while its connection is lost', { reply: [{ write: 'One ' }, { write: 'two ' }, 'retry', 'hold'] }],
  ['by a Claude that does not listen', { reply: [{ write: 'One ' }, { write: 'two ' }, 'hold'], ignoresInterrupts: true }],
])('a reply stopped %s keeps what was written, and Claude is told what it was', async (_description, scenario) => {
  controlClock();
  const { claude, client, imitate } = await startChat(scenario);
  const id = await client.start();
  await client.say(id, 'Count');
  await client.written(id, 'One two ');
  await claude.holding();

  const stopping = client.stop(id);
  await settle();
  if (scenario.ignoresInterrupts) await vi.advanceTimersByTimeAsync(5_000);
  await stopping;
  await imitate({});
  await client.say(id, 'Go on');
  await client.ended(id, 2);
  await client.say(id, 'Thanks');
  await client.ended(id, 3);

  expect((await client.load(id)).history.slice(0, 5)).toEqual([
    { kind: 'user', text: 'Count' },
    { kind: 'assistant', text: 'One two ' },
    { kind: 'note', text: 'Stopped.' },
    { kind: 'user', text: 'Go on' },
    { kind: 'assistant', text: 'Hello from Claude.' },
  ]);
  const [, afterwards, later] = await claude.asked();
  expect(afterwards?.known.at(-1)).toMatch(/^user: .*cut off.*-----\nOne two \n----- end of your cut-off reply \w+ -----\n\nGo on$/s);
  expect(later?.known.at(-1), 'told only once').toBe('user: \nThanks');
});

test('stopping a conversation that is not working changes nothing', async () => {
  const { client } = await startChat();
  const id = await client.start();
  await client.say(id, 'Hi');
  await client.ended(id);
  const before = await client.load(id);

  expect(await client.ask('POST', `/v1/sessions/${id}/stop`)).toEqual({ status: 200, body: { session: before.session } });

  expect(await client.load(id)).toEqual(before);
});
