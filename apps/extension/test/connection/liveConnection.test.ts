import type { ServerResponse } from 'node:http';
import { MAX_REQUEST_BYTES, type ServerEvent } from '@sidepiper/protocol';
import { expect, test, vi } from 'vitest';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { startTestServer, temporaryFolder } from '../../../server/test/support/testServer';
import { connectTo } from './support/connectTo';
import { always, HEALTHY, HELLO, sayHello, startOddServer, withEvents, type OddServer } from './support/oddServer';

const SECOND = 1000;

test('a server that stops and comes back is connected again without help', async () => {
  controlClock();
  const dataDir = await temporaryFolder();
  const server = await startTestServer({ dataDir });
  const { states, reached } = connectTo({ address: server.url, key: server.key });
  await reached('connected');

  await server.close();
  expect(await reached('reconnecting')).toEqual({ status: 'reconnecting', problem: null });
  await vi.advanceTimersByTimeAsync(1 * SECOND);
  await until(() => states.length === 4);
  expect(states.at(-1), 'one failed attempt is no reason to give up').toEqual({ status: 'reconnecting', problem: null });

  await startTestServer({ dataDir, port: Number(new URL(server.url).port) });
  await vi.advanceTimersByTimeAsync(2 * SECOND);
  await reached('connected');
});

const healthChecks = (server: OddServer) => server.requests.filter(({ path }) => path === '/v1/health').length;

/** Checks that exactly one new attempt starts after this many seconds, and none before. Waits until it has failed. */
async function expectNextAttemptAfter(seconds: number, server: OddServer, states: readonly unknown[]): Promise<void> {
  const attempts = healthChecks(server);
  const statesBefore = states.length;
  await vi.advanceTimersByTimeAsync(seconds * SECOND - 1);
  await settle();
  expect(healthChecks(server), `before ${seconds} seconds`).toBe(attempts);
  await vi.advanceTimersByTimeAsync(1);
  await until(() => healthChecks(server) === attempts + 1 && states.length > statesBefore);
}

test('the waits between attempts grow to 30 seconds and stay there', async () => {
  controlClock();
  const server = await startOddServer(always(502, ''));
  const { states, reached } = connectTo({ address: server.url, keepTrying: true });
  await reached('reconnecting');

  for (const seconds of [1, 2, 4, 8, 16, 30, 30]) await expectNextAttemptAfter(seconds, server, states);
});

test('while the server stays away, the user is told why, but not at once', async () => {
  controlClock();
  const server = await startOddServer(always(502, ''));
  const { states, reached } = connectTo({ address: server.url, keepTrying: true });
  await reached('reconnecting');

  for (const seconds of [1, 2]) await expectNextAttemptAfter(seconds, server, states);
  expect(await reached('reconnecting')).toEqual({ status: 'reconnecting', problem: null });

  await expectNextAttemptAfter(4, server, states);
  expect((await reached('reconnecting')).problem?.summary).toMatch(/is off or can't be reached/);
});

test('a server that accepts and then closes at once is not asked every second', async () => {
  controlClock();
  const server = await startOddServer(withEvents((_request, response) => response.end(HELLO)));
  const { states, reached } = connectTo({ address: server.url });
  await reached('reconnecting');

  for (const seconds of [1, 2, 4, 8]) {
    await expectNextAttemptAfter(seconds, server, states);
    await reached('reconnecting');
  }
});

test('a connection that lasted 30 seconds is missed after 1 second again', async () => {
  controlClock();
  let stream: ServerResponse | undefined;
  const server = await startOddServer(
    withEvents((_request, response) => {
      stream = response;
      response.write(HELLO);
    }),
  );
  const { states, reached } = connectTo({ address: server.url });
  for (const seconds of [1, 2, 4]) {
    await reached('connected');
    stream?.end();
    await reached('reconnecting');
    await expectNextAttemptAfter(seconds, server, states);
  }

  await reached('connected');
  await vi.advanceTimersByTimeAsync(30 * SECOND);
  stream?.end();
  await reached('reconnecting');

  await expectNextAttemptAfter(1, server, states);
});

test('40 seconds of silence count as lost, and a keep-alive starts them again', async () => {
  controlClock();
  let stream: ServerResponse | undefined;
  const server = await startOddServer(
    withEvents((_request, response) => {
      stream = response;
      response.write(HELLO);
    }),
  );
  const { states, reached, heard } = connectTo({ address: server.url });
  await reached('connected');

  await vi.advanceTimersByTimeAsync(39 * SECOND);
  stream?.write(`: keep-alive\n\n${HELLO}`);
  await heard(2);
  await vi.advanceTimersByTimeAsync(39 * SECOND);
  await settle();
  expect(states).toEqual([{ status: 'connecting' }, { status: 'connected' }]);

  await vi.advanceTimersByTimeAsync(1 * SECOND);
  await reached('reconnecting');
});

test.each([
  ['the key was changed', always(401, '{"error":"The access key is missing or not correct."}'), /didn't accept this access key/],
  ['the server was updated', always(200, JSON.stringify({ ...HEALTHY, protocol: HEALTHY.protocol + 1 })), /different versions/],
])('when %s, the retries stop and say why, before any event is used', async (_description, laterHealth, summary) => {
  controlClock();
  let checks = 0;
  const server = await startOddServer(
    withEvents(
      (_request, response) => response.end(HELLO),
      (request, response) => {
        (++checks === 1 ? always(200, JSON.stringify(HEALTHY)) : laterHealth)(request, response);
      },
    ),
  );
  const { events, reached, failure } = connectTo({ address: server.url, keepTrying: true });
  await reached('reconnecting');
  await vi.advanceTimersByTimeAsync(1 * SECOND);

  expect((await failure()).summary).toMatch(summary);
  const { length: requests } = server.requests;
  await vi.advanceTimersByTimeAsync(60 * SECOND);
  await settle();
  expect(server.requests).toHaveLength(requests);
  expect(events).toHaveLength(1);
});

function helloNaming(callId: string): ServerEvent {
  return { type: 'hello', sessions: [], unansweredCallIds: [callId] };
}

const FIRST = helloNaming('11111111-1111-4111-8111-111111111111');
const LAST = helloNaming('22222222-2222-4222-8222-222222222222');
const asData = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

const WAITING_CALL = { type: 'tool_call', sessionId: '44444444-4444-4444-8444-444444444444', callId: '55555555-5555-4555-8555-555555555555', tool: 'run_command', args: { command: 'npm test' } } as const;
const STILL_WAITS = asData({ type: 'hello', sessions: [], unansweredCallIds: [WAITING_CALL.callId] }) + asData(WAITING_CALL);
const SIGN_IN_PAGE = '<html><body><h1>Welcome</h1><p>Sign in to use the Wi-Fi.</p></body></html>';

test('a computer that wakes after an hour notices the silent connection, keeps trying at most 30 seconds apart through a missing network and a sign-in page, and gets its waiting call back', async () => {
  controlClock();
  let network: 'up' | 'down' | 'signIn' = 'up';
  const server = await startOddServer((request, response) => {
    if (network === 'down') request.socket.destroy();
    else if (network === 'signIn') always(200, SIGN_IN_PAGE, { 'content-type': 'text/html' })(request, response);
    // The server keeps the stream open, but nothing comes through any more once the computer sleeps.
    else withEvents((_request, stream) => stream.write(STILL_WAITS))(request, response);
  });
  const { states, events, reached, heard } = connectTo({ address: server.url });
  await heard(2);

  // Asleep: the clock of the wall moves on, the program's timers don't.
  vi.setSystemTime(Date.now() + 60 * 60 * SECOND);
  network = 'down';
  await vi.advanceTimersByTimeAsync(40 * SECOND);
  expect(await reached('reconnecting')).toEqual({ status: 'reconnecting', problem: null });

  for (const seconds of [1, 2, 4]) await expectNextAttemptAfter(seconds, server, states);
  expect((await reached('reconnecting')).problem?.summary).toMatch(/didn't answer/);
  network = 'signIn';
  for (const seconds of [8, 16, 30, 30]) await expectNextAttemptAfter(seconds, server, states);
  expect((await reached('reconnecting')).problem?.summary).toMatch(/isn't SidePiper/);
  network = 'up';
  await vi.advanceTimersByTimeAsync(30 * SECOND);

  await heard(4);
  expect(states.filter(({ status }) => status === 'failed')).toEqual([]);
  expect(states.at(-1)).toEqual({ status: 'connected' });
  expect(events.slice(2)).toEqual(events.slice(0, 2));
});

test('events that arrive in pieces are put back together, wherever they were cut', async () => {
  // Most of these characters take several bytes, so they get cut in the middle too.
  const written: ServerEvent = { type: 'delta', sessionId: '33333333-3333-4333-8333-333333333333', rev: 1, text: 'Grüße, 日本 👩‍🚀', startsOver: false };
  const stream = Buffer.from(`${asData(FIRST)}: keep-alive\n\n${asData(written)}${asData(LAST)}`);
  const server = await startOddServer(
    withEvents((_request, response) => {
      void (async () => {
        for (const byte of stream) await new Promise((sent) => response.write(Buffer.of(byte), sent));
      })();
    }),
  );
  const { events, heard } = connectTo({ address: server.url });

  await heard(3);

  expect(events).toEqual([FIRST, written, LAST]);
});

test.each([
  ['damaged', 'data: {"type":"hel\n\n'],
  ['not an object', 'data: null\n\n'],
  ['of a type from a newer version', asData({ type: 'weather', rain: true })],
  ['missing a part', asData({ type: 'hello' })],
  ['empty', 'data:\n\n'],
  ['too large to keep', `data: "${'x'.repeat(MAX_REQUEST_BYTES)}"\n\n`],
])('an event that is %s is left out, and the next one still arrives', async (_description, odd) => {
  const server = await startOddServer(withEvents((_request, response) => response.write(asData(FIRST) + odd + asData(LAST))));
  const { events, states, heard } = connectTo({ address: server.url });

  await heard(2);

  expect(events).toEqual([FIRST, LAST]);
  expect(states.at(-1)).toEqual({ status: 'connected' });
});

test.each([
  ['nothing at all', () => undefined],
  ['only something unreadable', (_request: unknown, response: ServerResponse) => response.write('data: {"type":"hel\n\n')],
])('health that works while the events bring %s says what holds them back', async (_description, events) => {
  controlClock();
  const server = await startOddServer(withEvents(events));
  const { states, failure } = connectTo({ address: server.url });
  await until(() => server.requests.length === 2);

  await vi.advanceTimersByTimeAsync(14_999);
  expect(states).toEqual([{ status: 'connecting' }]);
  await vi.advanceTimersByTimeAsync(1);

  const problem = await failure();
  expect(problem.summary).toMatch(/live updates don't arrive/);
  expect(problem.nextStep).toMatch(/named tunnel/);
});

test('closing ends the connection at once, and nothing is reported afterwards', async () => {
  let left = false;
  const server = await startOddServer(
    withEvents((request, response) => {
      response.on('close', () => {
        left = true;
      });
      sayHello(request, response);
    }),
  );
  const { connection, states, reached } = connectTo({ address: server.url });
  await reached('connected');
  const before = [...states];

  connection.close();

  await until(() => left);
  expect(states).toEqual(before);
});

test.each(['connected', 'reconnecting'] as const)('closing in answer to "%s" reports nothing more and leaves nothing running', async (status) => {
  controlClock();
  const server = await startOddServer(withEvents((_request, response) => response.end(HELLO + HELLO)));
  const { connection, states, events } = connectTo({ address: server.url, whenReached: { status, act: () => { connection.close(); } } });

  await until(() => states.at(-1)?.status === status);
  const eventsBefore = status === 'connected' ? 0 : 2;
  await vi.advanceTimersByTimeAsync(60 * SECOND);
  await settle();

  expect(states.at(-1)?.status).toBe(status);
  expect(events).toHaveLength(eventsBefore);
  expect(healthChecks(server)).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('closing while waiting to try again ends the attempts', async () => {
  controlClock();
  const server = await startOddServer(always(502, ''));
  const { connection, states, reached } = connectTo({ address: server.url, keepTrying: true });
  await reached('reconnecting');
  const before = [...states];

  connection.close();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60 * SECOND);
  await settle();

  expect(healthChecks(server)).toBe(1);
  expect(states).toEqual(before);
});
