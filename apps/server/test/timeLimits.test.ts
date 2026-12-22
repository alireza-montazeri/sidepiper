import { connect, type Socket } from 'node:net';
import { ErrorAnswerSchema, type ServerEvent } from '@sidepiper/protocol';
import { describe, expect, test } from 'vitest';
import { settle } from '../../../test/support/clock';
import { openStream } from './support/openStream';
import { bearer, send } from './support/send';
import { startChat } from './support/startChat';
import { startTestServer, type TestServer } from './support/testServer';

/**
 * The real times are seconds and minutes, so these tests give the server shorter ones, which only they can set. What an
 * honest client does stays well inside them, and what is turned away goes far past them, so a slow computer passes too.
 */
const SHORT = { headersMs: 600, idleMs: 600, requestMs: 1_500, checkEveryMs: 100 } as const;

/** A connection that sends exactly what it is told, and says when the server has closed it, with what it answered. */
function rawConnection(server: TestServer): { socket: Socket; answered: Promise<string> } {
  const { port } = new URL(server.url);
  const socket = connect(Number(port), '127.0.0.1');
  let received = '';
  socket.setEncoding('utf8');
  socket.on('data', (text: string) => {
    received += text;
  });
  socket.on('error', () => undefined);
  return { socket, answered: new Promise((resolve) => socket.on('close', () => { resolve(received); })) };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Sends a request in pieces, the next one after `pauseMs`, as a slow line does. */
async function sendSlowly(server: TestServer, { pieces, pauseMs }: { pieces: number; pauseMs: number }): Promise<string> {
  const { socket, answered } = rawConnection(server);
  const body = Buffer.alloc(pieces * 1024, 'a');
  socket.write(`POST /v1/no-such-address HTTP/1.1\r\nHost: sidepiper\r\nAuthorization: Bearer ${server.key}\r\nContent-Length: ${String(body.length)}\r\nConnection: close\r\n\r\n`);
  for (let piece = 0; piece < pieces && !socket.destroyed; piece++) {
    await wait(pauseMs);
    socket.write(body.subarray(piece * 1024, (piece + 1) * 1024));
  }
  return answered;
}

describe('time limits', () => {
  test('a request whose headers come in time is answered, and one whose headers never end is turned away', async () => {
    const server = await startTestServer({ limits: SHORT });
    const honest = rawConnection(server);
    const slow = rawConnection(server);

    honest.socket.write('GET /v1/health HTTP/1.1\r\nHost: sidepiper\r\n');
    slow.socket.write('GET /v1/health HTTP/1.1\r\nHost: sidepiper\r\n');
    await wait(100);
    honest.socket.write(`Authorization: Bearer ${server.key}\r\nConnection: close\r\n\r\n`);

    expect(await honest.answered).toMatch(/^HTTP\/1\.1 200 /);
    expect(await slow.answered).not.toMatch(/ 200 /);
  });

  test('a slow upload that keeps sending is taken, and one that stops is turned away', async () => {
    const server = await startTestServer({ limits: SHORT });

    const [honest, stalled] = await Promise.all([
      // Longer than the time a connection may be quiet, but never quiet for long.
      sendSlowly(server, { pieces: 8, pauseMs: 100 }),
      sendSlowly(server, { pieces: 2, pauseMs: 2_000 }),
    ]);

    expect(honest).toMatch(/^HTTP\/1\.1 404 /);
    expect(stalled).toBe('');
  });

  test('a request that takes longer than the whole time for one is turned away, however steadily it sends', async () => {
    const server = await startTestServer({ limits: SHORT });

    const answer = await sendSlowly(server, { pieces: 30, pauseMs: 100 });

    expect(answer).not.toMatch(/ 404 /);
  });

  test('an event stream stays open however quiet it is', async () => {
    const server = await startTestServer({ limits: SHORT });
    const stream = await openStream(server, 'project-one');
    await stream.next();

    await wait(3 * SHORT.idleMs);
    const event: ServerEvent = { type: 'hello', sessions: [], unansweredCallIds: [] };
    server.events.publish('project-one', event);

    expect(await stream.next()).toEqual(event);
  });

  test("a call of Claude's tools waits for the user's computer however long it takes", async () => {
    const { client, claude } = await startChat({ reply: [{ call: { tool: 'read_file', args: { path: 'a.txt' } } }, { write: 'Read.' }] }, SHORT);
    const id = await client.start({ mode: 'code', env: { system: 'linux' } });
    await client.say(id, 'Read it');
    const [call] = await client.calls(1);
    if (!call) throw new Error('No call.');

    await wait(3 * SHORT.idleMs);
    expect(await client.answerCall(call, 'The text.')).toBe(200);
    await client.ended(id);

    expect(await claude.received()).toMatchObject([{ text: 'The text.', isError: false }]);
  });
});

describe('connections', () => {
  test('up to the limit they are answered, and one more is told to wait, in words', async () => {
    const server = await startTestServer({ limits: { connections: 3 } });
    const held = [rawConnection(server), rawConnection(server)];
    await settle();

    expect((await send(server.url, '/v1/health', { headers: bearer(server.key) })).status, 'the third').toBe(200);
    const stream = await openStream(server, 'project-one');
    await stream.next();
    const refused = await send(server.url, '/v1/health', { headers: bearer(server.key) });

    expect(refused.status).toBe(429);
    expect(ErrorAnswerSchema.parse(JSON.parse(refused.body)).error).toMatch(/too many connections.*Wait a minute, then try again/is);
    for (const { socket } of held) socket.destroy();
    await settle();
    expect((await send(server.url, '/v1/health', { headers: bearer(server.key) })).status).toBe(200);
  });

  test('far past the limit, a connection is closed at once', async () => {
    const server = await startTestServer({ limits: { connections: 2 } });
    const held = [rawConnection(server), rawConnection(server), rawConnection(server), rawConnection(server)];
    await settle();

    const extra = rawConnection(server);

    expect(await extra.answered).toBe('');
    for (const { socket } of held) socket.destroy();
  });
});
