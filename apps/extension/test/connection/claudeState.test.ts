import type { ServerResponse } from 'node:http';
import { SessionAnswerSchema } from '@sidepiper/protocol';
import { expect, test, vi } from 'vitest';
import * as z from 'zod';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { createFakeClaude } from '../../../../test/fake-claude/createFakeClaude';
import { startTestServer, temporaryFolder } from '../../../server/test/support/testServer';
import { connectTo } from './support/connectTo';
import { HEALTHY, HELLO, sayHello, startOddServer, withEvents } from './support/oddServer';

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;

/** Less than the 40 seconds of silence after which the connection counts as lost. */
const STEP = 35 * SECOND;

/** Every step can hold back what the server sent in it, so two of them have to stay under those 40 seconds. */
const SHORT_STEP = 15 * SECOND;

/** Moves the clock on in steps, so that the server's keep-alives arrive in between, as they would. */
async function wait(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= SHORT_STEP) {
    await vi.advanceTimersByTimeAsync(Math.min(left, SHORT_STEP));
    await settle();
  }
}

test('a sign-in that changes while connected shows by the hourly check, and the connection stays', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'none' });
  const server = await startTestServer({ claude: claude.program });
  const { claudes, states, reached } = connectTo({ address: server.url, key: server.key });
  await reached('connected');
  expect(claudes).toEqual([{ state: 'signedOut', version: '2.1.351' }]);

  await claude.imitate({ signIn: 'subscription' });
  await wait(HOUR - SECOND);
  expect(claudes, 'not asked again before the hour').toHaveLength(1);
  await wait(SECOND);
  await until(() => claudes.length === 2);

  expect(claudes.at(-1)).toEqual({ state: 'signedIn', version: '2.1.351', billing: 'subscription' });
  expect(states).toEqual([{ status: 'connecting' }, { status: 'connected' }]);
  // An hour in steps takes a while in real time.
}, 90_000);

test('a reply that fails because Claude is signed out makes the connection ask again at once', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription' });
  const server = await startTestServer({ claude: claude.program });
  const { connection, claudes, reached } = connectTo({ address: server.url, key: server.key });
  await reached('connected');
  await claude.imitate({ signIn: 'none', reply: [{ fail: 'notSignedIn' }] });
  // The server keeps what Claude said for 10 seconds.
  await wait(10 * SECOND);

  const { session } = await connection.request({ method: 'POST', path: '/v1/sessions?project=project-one', body: { project: 'project-one', mode: 'chat' }, answer: SessionAnswerSchema });
  await connection.request({ method: 'POST', path: `/v1/sessions/${session.id}/messages?project=project-one`, body: { text: 'Hi' }, answer: z.object({}) });

  await until(() => claudes.length === 2);
  expect(claudes.at(-1)).toEqual({ state: 'signedOut', version: '2.1.351' });
});

test('Check again asks at once, and an answer that can not be read keeps the connection', async () => {
  controlClock();
  let claude: unknown = HEALTHY.claude;
  const server = await startOddServer(withEvents(sayHello, (_request, response) => response.end(JSON.stringify({ ...HEALTHY, claude }))));
  const { connection, claudes, states, reached } = connectTo({ address: server.url });
  await reached('connected');

  claude = { state: 'signedOut', version: '2.1.351' };
  await connection.checkClaude();
  claude = { state: 'somethingNew' };
  await connection.checkClaude();

  expect(claudes).toEqual([HEALTHY.claude, { state: 'signedOut', version: '2.1.351' }, { state: 'unchecked' }]);
  expect(states).toEqual([{ status: 'connecting' }, { status: 'connected' }]);
});

const SIGNED_OUT = { state: 'signedOut', version: '2.1.351' } as const;

/**
 * A server whose answers about Claude the test gives one by one. The first health check of each connection is answered
 * at once with what `claude` holds, so that the connection opens.
 */
async function startHeldServer() {
  const held: ServerResponse[] = [];
  const streams: ServerResponse[] = [];
  const state = { claude: HEALTHY.claude as unknown, isHolding: false, isKeyRefused: false };
  const server = await startOddServer(
    withEvents(
      (request, response) => {
        streams.push(response);
        sayHello(request, response);
      },
      (_request, response) => {
        if (state.isKeyRefused) response.writeHead(401).end(JSON.stringify({ error: 'The access key is wrong.' }));
        else if (state.isHolding) held.push(response);
        else response.end(JSON.stringify({ ...HEALTHY, claude: state.claude }));
      },
    ),
  );
  const checks = () => server.requests.filter(({ path }) => path === '/v1/health').length;
  /** Ends every event stream, as a dropped connection does. */
  const drop = () => {
    for (const stream of streams.splice(0)) stream.destroy();
  };
  /** Keeps the open streams alive while the clock moves. With an event, so that a test can tell when it has arrived. */
  const keepAlive = () => {
    for (const stream of streams) stream.write(`: keep-alive\n\n${HELLO}`);
  };
  return { server, held, state, checks, drop, keepAlive };
}

/** Moves the clock on in steps, with keep-alives in between, as the server would send them. */
async function waitWith(keepAlive: () => void | Promise<void>, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= STEP) {
    await keepAlive();
    await vi.advanceTimersByTimeAsync(Math.min(left, STEP));
    await settle();
  }
}

test('quick presses of Check again start one check, and a press after its answer starts the next', async () => {
  const { server, held, state, checks } = await startHeldServer();
  const { connection, claudes, reached } = connectTo({ address: server.url });
  await reached('connected');
  state.isHolding = true;

  const presses = [connection.checkClaude(), connection.checkClaude(), connection.checkClaude()];
  await until(() => held.length > 0);
  await settle();

  expect(checks()).toBe(2);
  held[0]?.end(JSON.stringify({ ...HEALTHY, claude: SIGNED_OUT }));
  await Promise.all(presses);
  expect(claudes).toEqual([HEALTHY.claude, SIGNED_OUT]);
  const next = connection.checkClaude();
  await until(() => held.length === 2);
  held[1]?.end(JSON.stringify(HEALTHY));
  await next;
  expect(checks()).toBe(3);
});

test('an answer to a check that began before the connection dropped never replaces the newer one', async () => {
  const { server, held, state, drop } = await startHeldServer();
  const { connection, claudes, states, reached } = connectTo({ address: server.url });
  await reached('connected');
  state.isHolding = true;
  const early = connection.checkClaude();
  await until(() => held.length === 1);

  state.isHolding = false;
  state.claude = SIGNED_OUT;
  drop();
  await until(() => states.filter(({ status }) => status === 'connected').length === 2);
  await until(() => claudes.length === 2);
  const pressedNow = connection.checkClaude();
  held[0]?.end(JSON.stringify(HEALTHY));
  await Promise.all([early, pressedNow]);

  expect(claudes).toEqual([HEALTHY.claude, SIGNED_OUT, SIGNED_OUT]);
  expect(connection.claude).toEqual(SIGNED_OUT);
}, 15_000);

test('a failed check is tried again after a minute, not hourly, and the hourly checks follow once it works', async () => {
  controlClock();
  const { server, state, checks, keepAlive } = await startHeldServer();
  const { connection, claudes, events, heard, states, reached } = connectTo({ address: server.url });
  /** The clock never moves before the keep-alive is there, or a slow computer would lose the connection. */
  const stay = (ms: number) =>
    waitWith(async () => {
      const { length } = events;
      keepAlive();
      await heard(length + 1);
    }, ms);
  await reached('connected');
  state.claude = { state: 'somethingNew' };
  await connection.checkClaude();
  expect(claudes.at(-1)).toEqual({ state: 'unchecked' });
  const before = checks();

  await stay(55 * SECOND);
  expect(checks(), 'not before about a minute').toBe(before);
  // Each time only a little over a minute, and then the answer, so that no check runs into its own time limit.
  await stay(7 * SECOND);
  await until(() => claudes.length === 3);
  await stay(62 * SECOND);
  await until(() => claudes.length === 4);
  expect(checks()).toBe(before + 2);
  state.claude = HEALTHY.claude;
  await stay(62 * SECOND);
  await until(() => claudes.at(-1)?.state === 'signedIn');

  const working = checks();
  await stay(5 * 60 * SECOND);
  expect(checks(), 'then only every hour').toBe(working);
  expect(states).toEqual([{ status: 'connecting' }, { status: 'connected' }]);
}, 30_000);

test.each(['the connection is lost for good', 'the extension closes'])('a failed check is not tried again once %s', async (how) => {
  controlClock();
  const { server, state, checks, drop, keepAlive } = await startHeldServer();
  const { connection, claudes, reached } = connectTo({ address: server.url });
  await reached('connected');
  state.claude = { state: 'somethingNew' };
  await connection.checkClaude();
  expect(claudes.at(-1)).toEqual({ state: 'unchecked' });

  if (how === 'the extension closes') connection.close();
  else {
    // A key refused on the next try ends the connection for good, so nothing asks the server any more.
    state.isKeyRefused = true;
    drop();
    await reached('reconnecting');
    await waitWith(keepAlive, 2 * SECOND);
    await reached('failed');
  }
  const before = checks();
  await waitWith(keepAlive, 5 * 60 * SECOND);

  expect(checks()).toBe(before);
}, 30_000);

test('an end of the sign-in that no date can hold goes missing, and the connection stays', async () => {
  const signedIn = { state: 'signedIn', version: '2.1.351', billing: 'subscription' } as const;
  // One past the latest moment a date can hold.
  const signInEnds = { earliest: 1_766_000_000_000, latest: 8_640_000_000_000_001 };
  const server = await startOddServer(withEvents(sayHello, (_request, response) => response.writeHead(200).end(JSON.stringify({ ...HEALTHY, claude: { ...signedIn, signInEnds } }))));

  const { claudes, reached } = connectTo({ address: server.url });
  await reached('connected');

  expect(claudes).toEqual([signedIn]);
});
