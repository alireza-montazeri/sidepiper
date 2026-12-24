import { expect, onTestFinished, test, vi } from 'vitest';
import type { FakeClaude } from '../../../test/fake-claude/createFakeClaude';
import { controlClock, settle, until } from '../../../test/support/clock';
import { runningClaudes, startChat } from './support/startChat';

const MINUTE = 60_000;

test('after a restart of the server, Claude still knows the conversation', async () => {
  const chat = await startChat({ reply: [{ write: 'Noted.' }] });
  const id = await chat.client.start();
  await chat.client.say(id, 'My number is 7');
  await chat.client.ended(id);
  const { rev } = await chat.client.load(id);

  const { client, claude } = await chat.restart();
  await client.say(id, 'What is my number?');
  await client.ended(id);

  expect(client.heard(id).map((event) => event.rev - rev), 'revision numbers go on as if nothing happened').toEqual([1, 2, 3, 4, 5]);

  expect((await client.load(id)).history.map(({ kind }) => kind)).toEqual(['user', 'assistant', 'user', 'assistant']);
  expect((await claude.asked()).at(-1)?.known).toEqual(['user: \nMy number is 7', 'assistant: Noted.', 'user: \nWhat is my number?']);
});

test('a server that crashes during a reply never uses a revision number twice', async () => {
  // Longer than any list of numbers that the server sets aside at once.
  const pieces = 10_010;
  const chat = await startChat({ reply: [...Array.from({ length: pieces }, () => ({ write: 'a' })), 'hold'] });
  const id = await chat.client.start();
  await chat.client.say(id, 'Count');
  await chat.client.written(id, 'a'.repeat(pieces));
  const { rev } = await chat.client.load(id);

  const { client } = await chat.restartAfterCrash();

  expect((await client.load(id)).rev).toBeGreaterThanOrEqual(rev);
});

test('a Claude with nothing to do is ended after 10 minutes, and the next message brings it back', async () => {
  controlClock();
  const { claude, client } = await startChat();
  const id = await client.start();
  await client.say(id, 'My number is 7');
  await client.ended(id);
  await vi.advanceTimersByTimeAsync(9 * MINUTE);
  await client.say(id, 'And my name is Kim');
  await client.ended(id, 2);

  await vi.advanceTimersByTimeAsync(10 * MINUTE - 1);
  await settle();
  expect(await runningClaudes(claude), 'counts from the last reply').toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  await until(async () => (await runningClaudes(claude)) === 0);

  await client.say(id, 'What do you know?');
  await client.ended(id, 3);
  expect(await claude.calls()).toHaveLength(2);
  expect((await claude.asked()).at(-1)?.known[0]).toContain('My number is 7');
});

test('at most four Claudes wait with nothing to do: the one that waited longest ends first, and its next message brings it back with what came before', async () => {
  const { claude, client } = await startChat();
  const ids: string[] = [];
  for (const number of [1, 2, 3, 4]) {
    const id = await client.start();
    await client.say(id, `My number is ${number}`);
    await client.ended(id);
    ids.push(id);
  }
  await settle();
  expect(await runningFor(claude, ids), 'four may wait').toEqual([true, true, true, true]);

  const fifth = await client.start();
  await client.say(fifth, 'My number is 5');
  await client.ended(fifth);
  ids.push(fifth);
  await until(async () => (await runningClaudes(claude)) === 4);
  expect(await runningFor(claude, ids)).toEqual([false, true, true, true, true]);

  await client.say(ids[0] ?? '', 'What is my number?');
  await client.ended(ids[0] ?? '', 2);
  expect((await claude.asked()).at(-1)?.known[0]).toContain('My number is 1');
  await until(async () => (await runningClaudes(claude)) === 4);
  expect(await runningFor(claude, ids), 'the second one has waited longest by now').toEqual([true, false, true, true, true]);
});

test('a Claude that works, or that a message has just taken up, is never ended for one that waits', async () => {
  const { claude, client } = await startChat({ replies: { Wait: ['hold', { write: 'Done.' }] } });
  const ids: string[] = [];
  for (const number of [1, 2, 3, 4]) {
    const id = await client.start();
    await client.say(id, `My number is ${number}`);
    await client.ended(id);
    ids.push(id);
  }
  const busy = await client.start();
  await client.say(busy, 'Wait');
  await claude.holding();
  await client.say(ids[0] ?? '', 'Wait');
  await claude.holding(2);

  const last = await client.start();
  await client.say(last, 'My number is 6');
  await client.ended(last);
  await settle();

  expect(await runningFor(claude, [...ids, busy, last]), 'three wait, and two work').toEqual([true, true, true, true, true, true]);
  expect(await claude.calls(), 'the first one kept its Claude').toHaveLength(6);
  await claude.goOn();
  await client.ended(busy);
  await client.ended(ids[0] ?? '', 2);
  await until(async () => (await runningClaudes(claude)) === 4);
  expect(await runningFor(claude, [...ids, busy, last]), 'the two that waited longest').toEqual([true, false, false, true, true, true]);
});

/** Whether a Claude runs for each of these conversations. */
async function runningFor(claude: FakeClaude, ids: readonly string[]): Promise<boolean[]> {
  const running = await claude.running();
  return ids.map((id) => running.some(({ args }) => args.includes(id)));
}

test('a message can change the model, and the conversation goes on with that one', async () => {
  const { claude, client } = await startChat({ endsSlowly: true });
  const id = await client.start({ model: 'haiku' });
  await client.say(id, 'My number is 7');
  await client.ended(id);
  await client.say(id, 'What is my number?', { model: 'opus' });
  await client.ended(id, 2);
  await client.say(id, 'Thanks');
  await client.ended(id, 3);

  const asked = await claude.asked();
  expect(asked.map(({ model }) => model)).toEqual(['haiku', 'opus', 'opus']);
  expect(asked.at(-1)?.known).toHaveLength(5);
  expect((await client.load(id)).session.model).toBe('opus');
  expect(await runningClaudes(claude)).toBe(1);
});

test('a conversation keeps its effort until a message changes it, and the default leaves it to Claude Code', async () => {
  const { claude, client } = await startChat({ endsSlowly: true });
  const id = await client.start({ effort: 'high' });
  expect((await client.load(id)).session.effort).toBe('high');
  await client.say(id, 'My number is 7');
  await client.ended(id);
  await client.say(id, 'What is my number?', { effort: 'max' });
  await client.ended(id, 2);
  await client.say(id, 'Thanks');
  await client.ended(id, 3);
  await client.say(id, 'Bye', { effort: 'default' });
  await client.ended(id, 4);

  const asked = await claude.asked();
  expect(asked.map(({ effort }) => effort)).toEqual(['high', 'max', 'max', null]);
  expect(asked.at(-1)?.known).toHaveLength(7);
  expect((await client.load(id)).session.effort).toBe('default');
  expect(await runningClaudes(claude)).toBe(1);
});

test("the effort chosen wins over one that the server's owner has set for Claude Code", async () => {
  vi.stubEnv('CLAUDE_CODE_EFFORT_LEVEL', 'low');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { claude, client } = await startChat();
  const id = await client.start();
  await client.say(id, 'Hi');
  await client.ended(id);
  await client.say(id, 'Think hard', { effort: 'high' });
  await client.ended(id, 2);

  expect((await claude.asked()).map(({ effort }) => effort)).toEqual(['low', 'high']);
});

test('any model of Claude can be used by its full name', async () => {
  const { claude, client } = await startChat();
  const id = await client.start({ model: 'claude-opus-4-7' });
  await client.say(id, 'Hi');
  await client.ended(id);
  await client.say(id, 'Again', { model: 'claude-haiku-4-5-20251001' });
  await client.ended(id, 2);

  expect((await claude.asked()).map(({ model }) => model)).toEqual(['claude-opus-4-7', 'claude-haiku-4-5-20251001']);
});

test('a conversation that Claude saved without getting to answer goes on from there', async () => {
  const { claude, client, imitate } = await startChat({ start: 'crashesAfterSaving' });
  const id = await client.start();
  await client.say(id, 'My number is 7');
  await client.ended(id);
  await imitate({});

  await client.say(id, 'What is my number?');
  await client.ended(id, 2);

  const { session, history } = await client.load(id);
  expect(session.lastRequest).toBe('completed');
  expect(history.slice(-2)).toEqual([{ kind: 'user', text: 'What is my number?' }, { kind: 'assistant', text: 'Hello from Claude.' }]);
  expect((await claude.asked()).at(-1)?.known[0]).toContain('My number is 7');
});

test('a first reply that ended before Claude saved it goes on, and is not taken for a forgotten one', async () => {
  const { claude, client, imitate } = await startChat({ savesLate: true, reply: [{ write: 'One ' }, 'crash'] });
  const id = await client.start();
  await client.say(id, 'Count');
  await client.ended(id);
  await imitate({});

  await client.say(id, 'Go on');
  await client.ended(id, 2);

  const { session, history } = await client.load(id);
  expect(session.lastRequest).toBe('completed');
  expect(history.map(({ kind }) => kind)).toEqual(['user', 'assistant', 'error', 'user', 'assistant']);
  expect((await claude.asked()).at(-1)?.known).toEqual([expect.stringMatching(/^user: .*cut off.*-----\nOne \n----- end of your cut-off reply \w+ -----\n\nGo on$/s)]);
});

test('a conversation that Claude has forgotten keeps its history, says so, and goes on', async () => {
  const chat = await startChat();
  const id = await chat.client.start();
  await chat.client.say(id, 'My number is 7');
  await chat.client.ended(id);
  const { claude, client } = await chat.restart();
  await claude.forgetEverything();

  await client.say(id, 'What is my number?');
  await client.ended(id);
  await client.say(id, 'It is 7');
  await client.ended(id, 2);

  expect((await client.load(id)).history).toMatchObject([
    { kind: 'user', text: 'My number is 7' },
    { kind: 'assistant' },
    { kind: 'user', text: 'What is my number?' },
    { kind: 'note', text: expect.stringMatching(/Claude no longer remembers.*tell it again/is) as string },
    { kind: 'assistant', text: 'Hello from Claude.' },
    { kind: 'user', text: 'It is 7' },
    { kind: 'assistant' },
  ]);
  expect((await claude.asked()).at(-1)?.known).toHaveLength(3);
});

test('a model that Claude refuses is explained in plain words, and the conversation goes on with another one', async () => {
  const { claude, client } = await startChat({ refusedModels: ['opus'] });
  const id = await client.start({ model: 'haiku' });
  await client.say(id, 'My number is 7');
  await client.ended(id);

  await client.say(id, 'What is my number?', { model: 'opus' });
  await client.ended(id, 2);

  const { history, session } = await client.load(id);
  expect(session).toMatchObject({ model: 'opus', lastRequest: 'failed' });
  expect(history.at(-1)).toEqual({
    kind: 'error',
    text: expect.stringMatching(/^Claude can't use the model "opus".*Choose another model, then send your message again\.$/s) as string,
    actor: 'user',
    cause: 'refusedModel',
    said: expect.stringMatching(/issue with the selected model/) as string,
  });
  await client.say(id, 'What is my number?', { model: 'sonnet' });
  await client.ended(id, 3);
  const asked = await claude.asked();
  expect(asked.at(-1)?.model).toBe('sonnet');
  expect(asked.at(-1)?.known[0]).toContain('My number is 7');
  expect((await client.load(id)).session).toMatchObject({ model: 'sonnet', lastRequest: 'completed' });
});
