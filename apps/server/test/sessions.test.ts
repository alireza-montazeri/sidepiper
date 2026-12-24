import { link, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorAnswerSchema } from '@sidepiper/protocol';
import { expect, test, vi } from 'vitest';
import { controlClock, until } from '../../../test/support/clock';
import { captureOutput } from './support/captureOutput';
import { Client } from './support/client';
import { runningClaudes, startChat } from './support/startChat';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

test('after a restart, hello lists the conversations and their histories are the same', async () => {
  const chat = await startChat();
  expect(chat.client.listed).toEqual([]);
  const used = await chat.client.start();
  await chat.client.say(used, 'Hi');
  await chat.client.ended(used);
  const unused = await chat.client.start({ model: 'haiku' });
  const before = [await chat.client.load(used), await chat.client.load(unused)];

  const { client } = await chat.restart();

  expect([await client.load(used), await client.load(unused)]).toEqual(before);
  expect(client.listed).toHaveLength(2);
  expect(client.listed).toEqual(expect.arrayContaining(before.map(({ session }) => session)));
});

test('another project can neither see, use nor change a conversation, and does not learn that it exists', async () => {
  const { claude, server, client } = await startChat({ reply: [{ write: 'Private' }, 'hold'] });
  const id = await client.start();
  await client.say(id, 'Hi');
  await client.written(id, 'Private');
  const before = await client.load(id);

  const other = await Client.connect(server, 'project-two');
  expect(other.listed).toEqual([]);
  for (const [method, action, body] of [
    ['GET', ''],
    ['POST', '/messages', { text: 'Hi' }],
    ['POST', '/messages', { text: '' }],
    ['POST', '/stop'],
    ['DELETE', ''],
  ] as const) {
    const answer = await other.ask(method, `/v1/sessions/${id}${action}`, body);
    expect(answer.status, `${method} ${action}`).toBe(404);
    expect(answer).toEqual(await other.ask(method, `/v1/sessions/${UNKNOWN}${action}`, body));
    expect(ErrorAnswerSchema.parse(answer.body).error).toMatch(/doesn't exist any more.*start a new one/is);
  }

  expect(await client.load(id)).toEqual(before);
  await claude.goOn();
  await client.ended(id);
  expect(other.heard(id)).toEqual([]);
});

test('a conversation deleted during a reply is gone at once, with its Claude and its files, and stays gone', async () => {
  const chat = await startChat({ reply: [{ write: 'Once ' }, 'hold', { write: 'upon' }] });
  const { claude, client } = chat;
  const id = await client.start();
  await client.say(id, 'Tell me a story');
  await client.written(id, 'Once ');
  const { rev } = await client.load(id);

  expect(await client.ask('DELETE', `/v1/sessions/${id}`)).toMatchObject({ status: 200 });

  expect((await client.ask('GET', `/v1/sessions/${id}`)).status).toBe(404);
  expect(await runningClaudes(claude)).toBe(0);
  await until(() => client.heard(id).at(-1)?.type === 'session_deleted');
  expect(client.heard(id).at(-1)).toEqual({ type: 'session_deleted', sessionId: id, rev: rev + 1 });
  expect(await readdir(join(chat.dataDir, 'sessions'))).toEqual([]);
  expect((await chat.restart()).client.listed).toEqual([]);
});

test.each([
  ['cut short', (whole: string) => whole.slice(0, whole.indexOf('secret plan') + 6)],
  ['empty', () => ''],
  ['about another conversation', (whole: string) => whole.replaceAll(/"id":"[^"]+"/g, `"id":"${UNKNOWN}"`)],
])('a conversation file that is %s is skipped, kept and named, and the others still load', async (_description, damage) => {
  const chat = await startChat();
  const [damaged, fine] = [await chat.client.start(), await chat.client.start()];
  await chat.client.say(damaged, 'My secret plan');
  await chat.client.ended(damaged);
  await chat.server.close();
  const file = join(chat.dataDir, 'sessions', damaged, 'session.json');
  const contents = damage(await readFile(file, 'utf8'));
  await writeFile(file, contents);

  const printed = captureOutput();
  const { client } = await chat.restart();

  expect(client.listed.map(({ id }) => id)).toEqual([fine]);
  expect(await readFile(file, 'utf8')).toBe(contents);
  expect(printed()).toContain(file);
  expect(printed()).not.toContain('secret');
});

test('a conversation saved with a model and an effort that this server does not offer goes on with the default ones', async () => {
  const chat = await startChat();
  const id = await chat.client.start({ model: 'haiku', effort: 'low' });
  await chat.server.close();
  const file = join(chat.dataDir, 'sessions', id, 'session.json');
  // Both become arguments for Claude.
  const saved = (await readFile(file, 'utf8')).replace('"model":"haiku"', '"model":"--dangerously-skip-permissions"').replace('"effort":"low"', '"effort":"--verbose"');
  expect(saved).toContain('--dangerously-skip-permissions');
  expect(saved).toContain('--verbose');
  await writeFile(file, saved);

  const { claude, client } = await chat.restart();
  expect((await client.load(id)).session).toMatchObject({ model: 'sonnet', effort: 'default' });
  await client.say(id, 'Hi');
  await client.ended(id);

  expect((await claude.asked()).map(({ model, effort }) => [model, effort])).toEqual([['sonnet', null]]);
});

test('a conversation from before efforts could be chosen goes on with the default one', async () => {
  const chat = await startChat();
  const id = await chat.client.start({ effort: 'low' });
  await chat.server.close();
  const file = join(chat.dataDir, 'sessions', id, 'session.json');
  const saved = (await readFile(file, 'utf8')).replace(',"effort":"low"', '');
  expect(saved).not.toContain('effort');
  await writeFile(file, saved);

  const { client } = await chat.restart();
  expect((await client.load(id)).session.effort).toBe('default');
});

test('a save that fails halfway keeps the last whole version, and the conversation goes on', async () => {
  const chat = await startChat();
  const id = await chat.client.start();
  await chat.client.say(id, 'Hi');
  await chat.client.ended(id);
  const { history } = await chat.client.load(id);
  // New versions are written here first, and that isn't possible as long as it is a folder.
  await mkdir(join(chat.dataDir, 'sessions', id, 'session.json.new'));
  const printed = captureOutput();

  await chat.client.say(id, 'My secret plan');
  await chat.client.ended(id, 2);

  expect((await chat.client.load(id)).history).toHaveLength(4);
  expect(printed()).toMatch(/couldn't save.*check that the disk has space/is);
  expect(printed()).not.toContain('secret');
  const { client } = await chat.restart();
  expect((await client.load(id)).history).toEqual(history);
});

test('while saving fails, the owner is told once, and it is tried again a few seconds later', async () => {
  controlClock();
  const chat = await startChat({ reply: Array.from({ length: 20 }, () => ({ write: 'a' })) });
  const id = await chat.client.start();
  // Stopped properly, the file holds the exact revision number, so every change after this has to be saved.
  const restarted = await chat.restart();
  const blocker = join(restarted.dataDir, 'sessions', id, 'session.json.new');
  await mkdir(blocker);
  const printed = captureOutput();
  const complaints = () => printed().match(/couldn't save/gi) ?? [];

  await restarted.client.say(id, 'Hi');
  await restarted.client.ended(id);
  expect(complaints()).toHaveLength(1);

  await rm(blocker, { recursive: true });
  await vi.advanceTimersByTimeAsync(5_000);
  await restarted.client.say(id, 'Again');
  await restarted.client.ended(id, 2);
  const { client } = await restarted.restartAfterCrash();
  expect((await client.load(id)).history).toHaveLength(4);
  expect(complaints()).toHaveLength(1);
});

// Windows ignores these permissions. The files get the ones of their folder there.
test.skipIf(process.platform === 'win32')('only the owner can read a saved conversation', async () => {
  const { dataDir, client } = await startChat();
  const id = await client.start();
  await client.say(id, 'Hi');
  await client.ended(id);

  const permissions = async (...path: string[]) => (await stat(join(dataDir, 'sessions', ...path))).mode & 0o777;
  expect(await permissions()).toBe(0o700);
  expect(await permissions(id)).toBe(0o700);
  expect(await permissions(id, 'session.json')).toBe(0o600);
});

test('a conversation is never saved into a file that was left beside its own', async () => {
  const { dataDir, client } = await startChat();
  const id = await client.start();
  const elsewhere = join(dataDir, 'elsewhere.txt');
  await writeFile(elsewhere, 'something else');
  // A link shares its contents, so writing into the leftover file would write there too, and keep its permissions.
  await link(elsewhere, join(dataDir, 'sessions', id, 'session.json.new'));

  await client.say(id, 'My secret plan');
  await client.ended(id);

  expect(await readFile(elsewhere, 'utf8')).toBe('something else');
  expect(await readFile(join(dataDir, 'sessions', id, 'session.json'), 'utf8')).toContain('My secret plan');
});

test('a fifth conversation has to wait while four are working, and so does a second message', async () => {
  const { claude, server, client } = await startChat({ reply: ['hold', { write: 'Done' }] });
  const other = await Client.connect(server, 'project-two');
  const working = [await client.start(), await client.start(), await client.start()];
  for (const id of working) await client.say(id, 'Work');
  const elsewhere = await other.start();
  await other.say(elsewhere, 'Work');
  const fifth = await client.start();

  const tooMany = await client.ask('POST', `/v1/sessions/${fifth}/messages`, { text: 'Work' });
  expect(tooMany.status).toBe(429);
  expect(ErrorAnswerSchema.parse(tooMany.body).error).toMatch(/4 conversations.*other windows and on other computers count too.*wait.*or stop one/is);
  expect((await client.load(fifth)).history).toEqual([]);

  const [busy = ''] = working;
  const tooSoon = await client.ask('POST', `/v1/sessions/${busy}/messages`, { text: 'More' });
  expect(tooSoon.status).toBe(409);
  expect(ErrorAnswerSchema.parse(tooSoon.body).error).toMatch(/still working.*wait.*or stop/is);
  expect((await client.load(busy)).history).toHaveLength(1);

  await claude.holding(4);
  await claude.goOn();
  await client.ended(busy);
  await client.say(busy, 'More');
});
