import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorAnswerSchema, PictureAnswerSchema } from '@sidepiper/protocol';
import { describe, expect, test } from 'vitest';
import { until } from '../../../test/support/clock';
import { picture } from '../../../test/support/pictures';
import { Client } from './support/client';
import { openChat, runningClaudes, startChat, type Chat } from './support/startChat';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const SCREENSHOT = picture('png', 1920, 1080, { size: 20_000 });
const NOTES = 'Buy milk\nCall Kim about the secret plan';

/** A conversation with one message that has a picture and a text file. */
async function sendPictureAndText(chat: Chat): Promise<string> {
  const id = await chat.client.start();
  const answer = await chat.client.ask('POST', `/v1/sessions/${id}/messages`, {
    text: 'Look',
    attachments: [
      { kind: 'picture', name: 'screen.png', type: 'image/png', data: Buffer.from(SCREENSHOT).toString('base64') },
      { kind: 'text', name: 'notes.txt', text: NOTES },
    ],
  });
  expect(answer.status).toBe(200);
  return id;
}

async function pictureIdOf(client: Client, id: string): Promise<string> {
  const [entry] = (await client.load(id)).history;
  const [attached] = entry?.kind === 'user' ? (entry.attachments ?? []) : [];
  if (attached?.kind !== 'picture') throw new Error('No picture in the history.');
  return attached.id;
}

test('the history lists the files of a message by name, kind and size, and one request returns the picture as it was sent', async () => {
  const chat = await startChat();
  const id = await sendPictureAndText(chat);
  await chat.client.ended(id);

  const { history, session } = await chat.client.load(id);
  expect(history[0]).toEqual({
    kind: 'user',
    text: 'Look',
    attachments: [
      { kind: 'picture', id: expect.stringMatching(/^[\da-f-]{36}$/) as string, name: 'screen.png', type: 'image/png', size: SCREENSHOT.length },
      { kind: 'text', name: 'notes.txt', size: Buffer.byteLength(NOTES) },
    ],
  });
  expect(session.title).toBe('Look');
  const answer = await chat.client.ask('GET', `/v1/sessions/${id}/pictures/${await pictureIdOf(chat.client, id)}`);
  expect(answer.status).toBe(200);
  const returned = PictureAnswerSchema.parse(answer.body);
  expect(returned.type).toBe('image/png');
  expect(Buffer.from(returned.data, 'base64').equals(Buffer.from(SCREENSHOT))).toBe(true);
  const saved = await readFile(join(chat.dataDir, 'sessions', id, 'session.json'), 'utf8');
  expect(saved, 'only the name and size of a text file').not.toContain('secret plan');
});

test('a picture is the same after a restart of the server', async () => {
  const chat = await startChat();
  const id = await sendPictureAndText(chat);
  await chat.client.ended(id);
  const pictureId = await pictureIdOf(chat.client, id);

  const { client } = await chat.restart();

  const returned = PictureAnswerSchema.parse((await client.ask('GET', `/v1/sessions/${id}/pictures/${pictureId}`)).body);
  expect(Buffer.from(returned.data, 'base64').equals(Buffer.from(SCREENSHOT))).toBe(true);
});

test('another project gets "not found" for a picture, as for one that never existed', async () => {
  const chat = await startChat();
  const id = await sendPictureAndText(chat);
  await chat.client.ended(id);
  const pictureId = await pictureIdOf(chat.client, id);

  const other = await Client.connect(chat.server, 'project-two');
  const answer = await other.ask('GET', `/v1/sessions/${id}/pictures/${pictureId}`);

  expect(answer.status).toBe(404);
  expect(answer).toEqual(await other.ask('GET', `/v1/sessions/${UNKNOWN}/pictures/${pictureId}`));
  for (const missing of [UNKNOWN, 'session.json', `..%2F..%2F${id}%2Fsession.json`]) {
    const unknown = await chat.client.ask('GET', `/v1/sessions/${id}/pictures/${missing}`);
    expect(unknown.status, missing).toBe(404);
    expect(ErrorAnswerSchema.parse(unknown.body).error).toMatch(/picture.*isn't on the server/i);
  }
});

test("Claude's own copies of pictures stay in the conversation's folder, and deleting during a reply removes all of it", async () => {
  const chat = await startChat({ reply: [{ write: 'Looking' }, 'hold'] });
  const id = await sendPictureAndText(chat);
  await chat.client.written(id, 'Looking');
  const folder = join(chat.dataDir, 'sessions', id);
  expect(await readdir(join(folder, 'tmp'), { recursive: true }), 'where Claude Code was told to keep them').not.toEqual([]);

  expect((await chat.client.ask('DELETE', `/v1/sessions/${id}`)).status).toBe(200);

  await until(async () => (await runningClaudes(chat.claude)) === 0);
  expect(existsSync(folder)).toBe(false);
});

describe('room for pictures', () => {
  const PHOTO = picture('jpeg', 800, 600, { size: 100_000 });
  /** What one message with the photo takes: the server's copy, and Claude's. */
  const TAKES = 2 * PHOTO.length;

  /** How many messages each conversation has taken, so that the reply to the next can be waited for. */
  const taken = new Map<string, number>();

  /** Answers with the status, and waits for the reply if the message was taken. */
  async function sendPhoto(client: Client, id: string): Promise<{ status: number | undefined; error?: string }> {
    const answer = await client.ask('POST', `/v1/sessions/${id}/messages`, {
      text: 'Look',
      attachments: [{ kind: 'picture', name: 'photo.jpg', type: 'image/jpeg', data: Buffer.from(PHOTO).toString('base64') }],
    });
    if (answer.status === 200) {
      const count = (taken.get(id) ?? 0) + 1;
      taken.set(id, count);
      await client.ended(id, count);
      return { status: 200 };
    }
    return { status: answer.status, error: ErrorAnswerSchema.parse(answer.body).error };
  }

  test.each([
    ['just fits', 2 * TAKES, 200],
    ['is one byte too many', 2 * TAKES - 1, 409],
  ])('a second photo that %s, with Claude\'s copies counted', async (_case, limit, status) => {
    const { client } = await startChat({}, { pictureBytes: limit });
    const id = await client.start();
    expect(await sendPhoto(client, id)).toEqual({ status: 200 });

    expect((await sendPhoto(client, id)).status).toBe(status);
  });

  test('past the limit, a message with pictures is refused with what to delete, other messages go on, and nothing is deleted', async () => {
    const { client, dataDir } = await startChat({}, { pictureBytes: TAKES });
    const id = await client.start();
    await sendPhoto(client, id);
    const before = await client.load(id);

    const refused = await sendPhoto(client, await client.start());

    expect(refused.status).toBe(409);
    expect(refused.error).toMatch(/no room for more pictures.*Delete some conversations you no longer need.*Messages without pictures still go/is);
    expect(await client.load(id)).toEqual(before);
    expect((await client.ask('GET', `/v1/sessions/${id}/pictures/${await pictureIdOf(client, id)}`)).status).toBe(200);
    expect(await readdir(join(dataDir, 'sessions', id, 'tmp'), { recursive: true }), "Claude's copy").not.toEqual([]);
    await client.say(id, 'Only words');
    await client.ended(id, 2);
  });

  test('deleting a conversation makes room for pictures again', async () => {
    const { client } = await startChat({}, { pictureBytes: TAKES });
    const first = await client.start();
    await sendPhoto(client, first);
    const second = await client.start();
    expect((await sendPhoto(client, second)).status).toBe(409);

    expect((await client.ask('DELETE', `/v1/sessions/${first}`)).status).toBe(200);

    expect(await sendPhoto(client, second)).toEqual({ status: 200 });
  });

  test.each([
    ['as it was', false],
    ['with a file that can no longer be read, so its conversation is left out', true],
  ])('after a restart, the pictures and Claude\'s copies of a conversation %s still count', async (_case, isDamaged) => {
    // Room for one photo and a half: without Claude's copy counted, the second would fit.
    const limits = { pictureBytes: TAKES + PHOTO.length };
    const chat = await startChat({}, limits);
    const id = await chat.client.start();
    await sendPhoto(chat.client, id);
    await chat.server.close();
    if (isDamaged) await writeFile(join(chat.dataDir, 'sessions', id, 'session.json'), 'damaged');

    const { client } = await openChat(chat.dataDir, chat.claude, limits);

    expect(client.listed.some((session) => session.id === id)).toBe(!isDamaged);
    expect((await sendPhoto(client, await client.start())).status).toBe(409);
  });
});
