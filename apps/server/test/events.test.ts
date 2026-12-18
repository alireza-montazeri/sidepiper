import { ServerResponse } from 'node:http';
import type { ServerEvent } from '@sidepiper/protocol';
import { expect, onTestFinished, test, vi } from 'vitest';
import { controlClock, until } from '../../../test/support/clock';
import { openStream } from './support/openStream';
import { startTestServer } from './support/testServer';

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
