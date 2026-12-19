import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorAnswerSchema, PictureAnswerSchema } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { until } from '../../../test/support/clock';
import { picture } from '../../../test/support/pictures';
import { Client } from './support/client';
import { runningClaudes, startChat, type Chat } from './support/startChat';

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
