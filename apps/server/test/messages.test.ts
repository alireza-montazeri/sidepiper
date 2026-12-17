import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorAnswerSchema } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { createFakeClaude, isRunning, type FakeClaude } from '../../../test/fake-claude/createFakeClaude';
import type { Scenario } from '../../../test/fake-claude/scenario';
import { until } from '../../../test/support/clock';
import { Client } from './support/client';
import { startTestServer, temporaryFolder, type TestServer } from './support/testServer';

/** A server with a Claude that answers like this, and a client for one project. */
async function startChat(scenario: Omit<Scenario, 'signIn'> = {}): Promise<{ claude: FakeClaude; server: TestServer; client: Client }> {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', ...scenario });
  const server = await startTestServer({ claude: claude.program });
  return { claude, server, client: await Client.connect(server) };
}

test('a reply arrives in pieces, then as one finished entry, and the history holds the same', async () => {
  const { client } = await startChat({ reply: [{ write: 'Hel' }, { write: 'lo ' }, { write: 'there.' }] });

  const id = await client.start();
  await client.say(id, 'Hi Claude\nHow are you?');
  await client.ended(id);

  const session = (details: object): unknown => expect.objectContaining({ id, mode: 'chat', model: 'sonnet', ...details });
  const about = { sessionId: id };
  const question = { kind: 'user', text: 'Hi Claude\nHow are you?' };
  const reply = { kind: 'assistant', text: 'Hello there.' };
  expect(client.heard(id)).toEqual([
    { type: 'session', ...about, rev: 1, session: session({ title: '', status: 'idle', lastRequest: 'none' }) },
    { type: 'item', ...about, rev: 2, index: 0, item: question },
    { type: 'session', ...about, rev: 3, session: session({ title: 'Hi Claude', status: 'working', lastRequest: 'none' }) },
    { type: 'delta', ...about, rev: 4, text: 'Hel', startsOver: false },
    { type: 'delta', ...about, rev: 5, text: 'lo ', startsOver: false },
    { type: 'delta', ...about, rev: 6, text: 'there.', startsOver: false },
    { type: 'item', ...about, rev: 7, index: 1, item: reply },
    { type: 'session', ...about, rev: 8, session: session({ title: 'Hi Claude', status: 'idle', lastRequest: 'completed' }) },
  ]);
  expect(await client.load(id)).toEqual({
    session: session({ title: 'Hi Claude', status: 'idle', lastRequest: 'completed' }),
    history: [question, reply],
    partial: '',
    rev: 8,
  });
});

test('a history loaded halfway through a reply continues with the events that follow it', async () => {
  const { claude, client } = await startChat({ reply: [{ write: 'One ' }, { write: 'two ' }, 'hold', { write: 'three.' }] });
  const id = await client.start();
  await client.say(id, 'Count to three');
  await client.written(id, 'One two ');

  const loaded = await client.load(id);
  await claude.goOn();
  await client.ended(id);

  expect(loaded).toMatchObject({ session: { status: 'working' }, history: [{ kind: 'user' }], partial: 'One two ' });
  const later = client.heard(id).filter(({ rev }) => rev > loaded.rev);
  expect(later).toMatchObject([
    { type: 'delta', rev: loaded.rev + 1, text: 'three.' },
    { type: 'item', index: loaded.history.length, item: { text: 'One two three.' } },
    { type: 'session' },
  ]);
});

test('a reply that searches the web comes as several entries, in order', async () => {
  const { claude, client } = await startChat({ reply: [{ write: 'Let me look.' }, { search: 'cats' }, { write: 'Cats ' }, { write: 'sleep a lot.' }] });
  const id = await client.start();
  await client.say(id, 'What do cats do?');
  await client.ended(id);

  expect((await client.load(id)).history).toEqual([
    { kind: 'user', text: 'What do cats do?' },
    { kind: 'assistant', text: 'Let me look.' },
    { kind: 'assistant', text: 'Cats sleep a lot.' },
  ]);
  await client.say(id, 'Thanks');
  await client.ended(id, 2);
  expect((await claude.asked()).at(-1)?.known, 'the search was allowed').toContain('tool: Web search results for query: "cats"');
});

test('a text that Claude starts again after a lost connection is not shown twice', async () => {
  const { claude, client } = await startChat({ reply: [{ write: 'Once ' }, { write: 'upon' }, 'retry', 'hold', { write: 'Once ' }, { write: 'upon a time' }] });
  const id = await client.start();
  await client.say(id, 'Tell me a story');
  await claude.holding();
  await client.written(id, 'Once upon');
  expect((await client.load(id)).partial, 'stays until there is new text').toBe('Once upon');
  await claude.goOn();
  await client.ended(id);

  expect(client.heard(id).filter(({ type }) => type === 'delta')).toMatchObject([
    { text: 'Once ', startsOver: false },
    { text: 'upon', startsOver: false },
    { text: 'Once ', startsOver: true },
    { text: 'upon a time', startsOver: false },
  ]);
  expect((await client.load(id)).history.at(-1)).toEqual({ kind: 'assistant', text: 'Once upon a time' });
});

test('unusual text goes both ways unharmed', async () => {
  // Many readers take the line separator in here for the end of a line.
  const text = 'Grüße 👋🏽 data: {"type":"hello"}\n\nid: 1\r\n\tand "quotes"\0';
  const { claude, client } = await startChat({ reply: Array.from(text, (write) => ({ write })) });
  const id = await client.start();
  await client.say(id, text);
  await client.ended(id);

  expect((await client.load(id)).history).toEqual([{ kind: 'user', text }, { kind: 'assistant', text }]);
  expect((await claude.asked()).at(-1)?.known.join()).toContain(text);
});

/** Claude Code answers these itself, and Claude never sees them. */
test.each(['/clear', '/model opus'])('typing "%s" sends it to Claude as text and runs nothing', async (text) => {
  const { claude, client } = await startChat();
  const id = await client.start();
  await client.say(id, 'Remember the number 7');
  await client.ended(id);
  await client.say(id, text);
  await client.ended(id, 2);

  expect((await client.load(id)).history.at(-1)).toEqual({ kind: 'assistant', text: 'Hello from Claude.' });
  const known = (await claude.asked()).at(-1)?.known ?? [];
  expect(known).toHaveLength(3);
  expect(known[0]).toContain('Remember the number 7');
  expect(known[2]).toContain(text);
});

/** Claude Code would read the file on the server and send it along. The owner's sign-in is a file too. */
test.each(['setting', 'rule'] as const)('a file named with "@" stays unread, even if the %s against it stops working', async (brokenFileBlock) => {
  const file = join(await temporaryFolder(), 'private.txt');
  await writeFile(file, 'the owner’s secret');
  const { claude, client } = await startChat({ brokenFileBlock });
  const id = await client.start();
  await client.say(id, `What does @"${file}" say?`);
  await client.ended(id);

  const known = (await claude.asked()).at(-1)?.known.join() ?? '';
  expect(known).toContain(file);
  expect(known).not.toContain('secret');
});

test('a Claude with more tools than web search is stopped before it answers', async () => {
  const { claude, client } = await startChat({ tools: ['WebSearch', 'Bash'], reply: ['hold'] });
  const id = await client.start();
  await client.say(id, 'Hi');
  await client.ended(id);

  const { session, history } = await client.load(id);
  expect(session.lastRequest).toBe('failed');
  expect(history).toEqual([{ kind: 'user', text: 'Hi' }, { kind: 'error', text: expect.stringMatching(/tools.*Bash.*whoever set up the server/is) as string }]);
  await until(async () => (await claude.calls()).every(({ pid }) => !isRunning(pid)));
  expect(await claude.asked()).toEqual([]);
});

test.each([
  ['without text', { text: ' \n' }, /empty.*write something/i],
  ['with attachments', { text: 'Look at this', attachments: [] }, /"attachments".*update/i],
  ['for a model that is not offered', { text: 'Hi', model: 'gpt' }, /"gpt".*choose another/i],
  ['that is not an object', ['Hi'], /damaged.*try again/i],
])('a message %s is refused with what to do, and changes nothing', async (_description, body, reason) => {
  const { claude, client } = await startChat();
  const id = await client.start();
  const before = await client.load(id);

  const answer = await client.ask('POST', `/v1/sessions/${id}/messages`, body);

  expect(answer.status).toBe(400);
  expect(ErrorAnswerSchema.parse(answer.body).error).toMatch(reason);
  expect(await client.load(id)).toEqual(before);
  expect(await claude.calls()).toEqual([]);
});

test.each([
  ['in Code mode', { mode: 'code' }, /"mode".*update/i],
  ['with a model that is not offered', { model: 'gpt' }, /"gpt".*choose another/i],
  ['with something this server does not know', { env: {} }, /"env".*update/i],
])('a conversation %s is refused with what to do', async (_description, body, reason) => {
  const { client } = await startChat();

  const answer = await client.ask('POST', '/v1/sessions', { project: 'project-one', mode: 'chat', ...body });

  expect(answer.status).toBe(400);
  expect(ErrorAnswerSchema.parse(answer.body).error).toMatch(reason);
});
