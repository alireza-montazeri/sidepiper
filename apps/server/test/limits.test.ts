import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorAnswerSchema } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { SERVER_LIMITS } from '../src/limits';
import { Client } from './support/client';
import { startChat } from './support/startChat';

/** The real limits are too large to reach in a test, so these tests set smaller ones. This one checks the real ones. */
test('the owner gets the limits that DESIGN names', () => {
  expect(SERVER_LIMITS).toEqual({
    projectSessions: 200,
    sessions: 1_000,
    storedBytes: 250 * 1024 * 1024,
    idleClaudes: 4,
    projectStreams: 5,
    streams: 50,
    waitingBytes: 200 * 1024 * 1024,
    pictureBytes: 1024 * 1024 * 1024,
    steps: 1_000,
    headersMs: 10_000,
    requestMs: 5 * 60_000,
    idleMs: 60_000,
    checkEveryMs: 1_000,
    connections: 200,
    heldBytes: 100 * 1024 * 1024,
    heldForSmallBytes: 10 * 1024 * 1024,
    freeDiskBytes: 500 * 1024 * 1024,
  });
});

test('a project takes conversations up to its limit, the next is refused with what to delete, and deleting one makes room', async () => {
  const { client, server } = await startChat({}, { projectSessions: 3, sessions: 10 });
  const ids = [await client.start(), await client.start(), await client.start()];

  const refused = await client.ask('POST', '/v1/sessions', { project: 'project-one', mode: 'chat' });

  expect(refused.status).toBe(409);
  expect(ErrorAnswerSchema.parse(refused.body).error).toMatch(/This project already has 3 conversations.*Delete some.*then start a new one/is);
  expect(client.listed).toEqual([]);
  await (await Client.connect(server, 'project-two')).start();
  expect((await client.ask('DELETE', `/v1/sessions/${ids[0] ?? ''}`)).status).toBe(200);
  await client.start();
});

test('the server takes conversations up to its limit from all projects together, and the next is refused in every project', async () => {
  const { client, server } = await startChat({}, { projectSessions: 3, sessions: 4 });
  const other = await Client.connect(server, 'project-two');
  await client.start();
  await client.start();
  await other.start();
  const last = await other.start();

  const third = await Client.connect(server, 'project-three');
  for (const [asking, project] of [[client, 'project-one'], [other, 'project-two'], [third, 'project-three']] as const) {
    const refused = await asking.ask('POST', '/v1/sessions', { project, mode: 'chat' });
    expect(refused.status).toBe(409);
    expect(ErrorAnswerSchema.parse(refused.body).error).toMatch(/already keeps 4 conversations from all your projects.*Delete some.*in another project/is);
  }
  expect((await other.ask('DELETE', `/v1/sessions/${last}`)).status).toBe(200);
  await client.start();
});

test('messages are taken while all conversations together are under their limit, and refused in every conversation once they reach it', async () => {
  const limit = 50_000;
  const { client, dataDir } = await startChat(
    { replies: { Big: [{ write: 'x'.repeat(49_000) }], More: [{ write: 'y'.repeat(1_000) }] } },
    { storedBytes: limit },
  );
  const id = await client.start();
  const other = await client.start();
  await client.say(id, 'Big');
  await client.ended(id);
  expect(await savedBytes(dataDir), 'just under the limit').toBeLessThan(limit);

  await client.say(other, 'More');
  await client.ended(other);
  expect(await savedBytes(dataDir), 'just over it').toBeGreaterThanOrEqual(limit);

  for (const conversation of [id, other, await client.start()]) {
    const before = await client.load(conversation);
    const refused = await client.ask('POST', `/v1/sessions/${conversation}/messages`, { text: 'Again' });
    expect(refused.status).toBe(409);
    expect(ErrorAnswerSchema.parse(refused.body).error).toMatch(/no room for more messages.*hold 0\.05 MB.*Delete some/is);
    expect(await client.load(conversation)).toEqual(before);
  }
  expect((await client.ask('DELETE', `/v1/sessions/${id}`)).status).toBe(200);
  await client.say(other, 'Again');
});

test('a nearly full disk takes no more messages, and says what to do, while reading, Stop and deleting go on', async () => {
  // More than any disk has free, as the test can't fill a real one.
  const { client } = await startChat({}, { freeDiskBytes: Number.MAX_SAFE_INTEGER });
  const id = await client.start();

  const refused = await client.ask('POST', `/v1/sessions/${id}/messages`, { text: 'Hello' });

  expect(refused).toEqual({
    status: 409,
    body: { error: "The server's disk is almost full, so it takes no new messages. Ask whoever set up the server to free some space: its guide says how. Reading, stopping and deleting conversations still work." },
  });
  expect((await client.load(id)).history).toEqual([]);
  expect((await client.ask('POST', `/v1/sessions/${id}/stop`)).status).toBe(200);
  expect((await client.ask('DELETE', `/v1/sessions/${id}`)).status).toBe(200);
});

/** What all conversations take on the disk, as the owner would count it. */
async function savedBytes(dataDir: string): Promise<number> {
  const folder = join(dataDir, 'sessions');
  let bytes = 0;
  for (const id of await readdir(folder)) bytes += (await stat(join(folder, id, 'session.json'))).size;
  return bytes;
}
