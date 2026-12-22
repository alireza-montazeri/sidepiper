import { randomUUID } from 'node:crypto';
import { ServerResponse } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import type { ServerEvent } from '@sidepiper/protocol';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { controlClock, until } from '../../../test/support/clock';
import { openStream, type OpenStream } from './support/openStream';
import { startTestServer, type Access, type TestServer } from './support/testServer';

test('a new stream starts with hello at once', async () => {
  const server = await startTestServer();

  const stream = await openStream(server, 'project-one');

  expect(stream.status).toBe(200);
  expect(stream.headers['content-type']).toBe('text/event-stream');
  expect(await stream.next()).toEqual({ type: 'hello', sessions: [], unansweredCallIds: [] });
});

/** The tests tell these apart by the call they name. */
function eventNaming(callId: string): ServerEvent {
  return { type: 'hello', sessions: [], unansweredCallIds: [callId] };
}

const FOR_ONE = eventNaming('11111111-1111-4111-8111-111111111111');
const FOR_TWO = eventNaming('22222222-2222-4222-8222-222222222222');

test('two projects connected at once each see only their own event', async () => {
  const server = await startTestServer();
  const one = await openStream(server, 'project-one');
  const two = await openStream(server, 'project-two');
  await one.next();
  await two.next();

  server.events.publish('project-two', FOR_TWO);
  server.events.publish('project-one', FOR_ONE);

  expect(await one.next()).toEqual(FOR_ONE);
  expect(await two.next()).toEqual(FOR_TWO);
});

test('a quiet stream gets a keep-alive every 15 seconds', async () => {
  controlClock();
  const server = await startTestServer();
  const stream = await openStream(server, 'project-one');
  await stream.next();

  await vi.advanceTimersByTimeAsync(14_999);
  server.events.publish('project-one', FOR_ONE);
  expect(await stream.next(), 'nothing before 15 seconds').toEqual(FOR_ONE);

  await vi.advanceTimersByTimeAsync(1);
  expect(await stream.next()).toBe(': keep-alive');

  await vi.advanceTimersByTimeAsync(15_000);
  expect(await stream.next()).toBe(': keep-alive');
});

test('a client that goes away is forgotten, and the others still get their events', async () => {
  const server = await startTestServer();
  const gone = await openStream(server, 'project-one');
  const here = await openStream(server, 'project-one');
  await gone.next();
  await here.next();
  // Writing to a closed connection fails without a sound, so a forgotten stream only shows by not being written to.
  const write = vi.spyOn(ServerResponse.prototype, 'write');
  onTestFinished(() => {
    write.mockRestore();
  });

  gone.disconnect();

  await until(() => {
    write.mockClear();
    server.events.publish('project-one', FOR_ONE);
    return write.mock.calls.length === 1;
  });
  expect(await here.next()).toEqual(FOR_ONE);
});

test('a client that stops reading is cut off and can come back, while another misses nothing', async () => {
  const server = await startTestServer();
  const slow = await openStream(server, 'project-one');
  const quick = await openStream(server, 'project-one');
  await slow.next();
  await quick.next();
  const megabyte = 'a'.repeat(1024 * 1024);
  const revs = Array.from({ length: 120 }, (_, index) => index + 1);

  for (const rev of revs) {
    const event: ServerEvent = { type: 'delta', sessionId: '11111111-1111-4111-8111-111111111111', rev, text: megabyte, startsOver: false };
    server.events.publish('project-one', event);
    expect(await quick.next()).toEqual(event);
  }

  const readAll = async () => {
    for (const rev of revs) expect(await slow.next()).toMatchObject({ rev });
  };
  await expect(readAll()).rejects.toThrow(/aborted|reset|ended/);
  expect(await (await openStream(server, 'project-one')).next()).toMatchObject({ type: 'hello' });
});

/** Opens a stream, and waits for its hello. */
async function connected(server: Access, project: string): Promise<OpenStream> {
  const stream = await openStream(server, project);
  expect(await stream.next()).toMatchObject({ type: 'hello' });
  return stream;
}

/** Whether a stream still gets what is sent to its project. A test event is sent to find out. */
async function isOpen(server: TestServer, stream: OpenStream, project: string): Promise<boolean> {
  const event = eventNaming(randomUUID());
  server.events.publish(project, event);
  try {
    // What came before is still on its way.
    while (!isDeepStrictEqual(await stream.next(), event));
    return true;
  } catch {
    return false;
  }
}

test('a project has up to five streams, and a sixth closes the oldest, so a window that reconnects is never refused', async () => {
  const server = await startTestServer();
  const streams = [];
  for (let count = 0; count < 5; count++) streams.push(await connected(server, 'project-one'));
  for (const stream of streams) expect(await isOpen(server, stream, 'project-one'), 'five may be open').toBe(true);

  const sixth = await connected(server, 'project-one');

  expect(await isOpen(server, sixth, 'project-one')).toBe(true);
  const [oldest, ...others] = streams;
  if (!oldest) throw new Error('No stream.');
  expect(await isOpen(server, oldest, 'project-one')).toBe(false);
  for (const stream of others) expect(await isOpen(server, stream, 'project-one')).toBe(true);
});

test('the server has up to 50 streams, and one more closes the oldest of the project that has most, so two windows never push each other out', async () => {
  const server = await startTestServer();
  const crowded = [];
  for (let count = 0; count < 5; count++) crowded.push(await connected(server, 'project-crowded'));
  // A window that was opened long ago and never comes back.
  const early = await connected(server, 'project-early');
  for (let project = 0; project < 42; project++) await connected(server, `project-other-${String(project)}`);
  const one = await connected(server, 'project-one');
  const two = await connected(server, 'project-two');
  expect(await isOpen(server, crowded[0] ?? never(), 'project-crowded'), 'fifty may be open').toBe(true);

  // A window comes back without its old connection having closed, as after sleep. The crowded project goes first.
  const ones = [one];
  for (let again = 0; again < 2; again++) ones.push(await connected(server, 'project-one'));
  for (const [index, stream] of crowded.entries()) expect(await isOpen(server, stream, 'project-crowded'), `crowded ${String(index)}`).toBe(index >= 2);

  // However often each comes back, the other's newest connection stays.
  const twos = [two];
  for (let again = 0; again < 8; again++) {
    ones.push(await connected(server, 'project-one'));
    expect(await isOpen(server, twos.at(-1) ?? never(), 'project-two')).toBe(true);
    twos.push(await connected(server, 'project-two'));
    expect(await isOpen(server, ones.at(-1) ?? never(), 'project-one')).toBe(true);
  }
  expect(await isOpen(server, ones[0] ?? never(), 'project-one'), 'its own oldest went').toBe(false);
  expect(await isOpen(server, twos[0] ?? never(), 'project-two'), 'its own oldest went').toBe(false);
  expect(await isOpen(server, early, 'project-early'), 'a window that is older than all of them stays').toBe(true);
});

function never(): never {
  throw new Error('Expected a value.');
}

describe('what waits for all streams together', () => {
  const limit = 40 * 1024 * 1024;
  const megabyte = 'a'.repeat(1024 * 1024);
  const delta = (rev: number): ServerEvent => ({ type: 'delta', sessionId: '11111111-1111-4111-8111-111111111111', rev, text: megabyte, startsOver: false });

  /** Two clients that don't read, and one that reads everything at once. */
  async function sendToSlowClients(megabytes: number) {
    const server = await startTestServer({ limits: { waitingBytes: limit } });
    const slow = [await connected(server, 'project-one'), await connected(server, 'project-one')];
    const quick = await connected(server, 'project-one');
    for (let rev = 1; rev <= megabytes; rev++) {
      server.events.publish('project-one', delta(rev));
      expect(await quick.next()).toEqual(delta(rev));
    }
    const readAll = async (stream: OpenStream) => {
      for (let rev = 1; rev <= megabytes; rev++) expect(await stream.next()).toMatchObject({ rev });
      return isOpen(server, stream, 'project-one');
    };
    return { kept: await Promise.all(slow.map((stream) => readAll(stream).catch(() => false))), quick: await isOpen(server, quick, 'project-one') };
  }

  test('just below the limit, everyone gets everything', async () => {
    // At most 38 MB wait, because the network itself holds some of it.
    expect(await sendToSlowClients(19)).toEqual({ kept: [true, true], quick: true });
  });

  test('past it, the client with most waiting is cut off, and the others miss nothing', async () => {
    const { kept, quick } = await sendToSlowClients(30);

    expect(kept.filter(Boolean)).toHaveLength(1);
    expect(quick).toBe(true);
  });
});
