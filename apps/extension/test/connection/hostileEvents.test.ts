import { MAX_FILE_BYTES, MAX_SESSIONS, type ServerEvent } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { connectTo } from './support/connectTo';
import { always, HEALTHY, startOddServer, withEvents } from './support/oddServer';

// What a hostile server sends on the event stream. Each test states how long the extension may be held up and how much
// memory it may take, with wide room for a slow computer: an honest computer needs a small part of either.

/** The longest the extension may go without getting to do anything else. */
const LONGEST_HOLD_MS = 2_000;
/** The most memory that reading may take beyond what the test itself holds. */
const MOST_MEMORY_BYTES = 200 * 1024 * 1024;

const FIRST = helloNaming('11111111-1111-4111-8111-111111111111');
const LAST = helloNaming('22222222-2222-4222-8222-222222222222');
const asData = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

const SUMMARY = {
  id: '33333333-3333-4333-8333-333333333333',
  title: 'Fix the login page',
  mode: 'code',
  model: 'claude-haiku-4-5',
  status: 'idle',
  lastRequest: 'completed',
  created: 1_766_000_000_000,
  updated: 1_766_000_000_000,
} as const;

/** As short as a conversation can be listed, as in the hello that was found to get through. */
const SHORTEST = { ...SUMMARY, title: '', model: '', lastRequest: 'none', created: 0, updated: 0 } as const;

function helloNaming(callId: string): ServerEvent {
  return { type: 'hello', sessions: [], unansweredCallIds: [callId] };
}

/** A hello that lists the same conversation this many times, written without building the list as objects. */
function helloListing(count: number, summary: object = SUMMARY): string {
  return `data: {"type":"hello","sessions":[${Array<string>(count).fill(JSON.stringify(summary)).join(',')}],"unansweredCallIds":[]}\n\n`;
}

/** Sends the stream in pieces, as a network does, and measures how long the extension was held up meanwhile. */
async function receive(stream: string, count: number): Promise<{ events: ServerEvent[]; longestHoldMs: number; memoryBytes: number; isConnected: boolean }> {
  const body = Buffer.from(stream);
  const server = await startOddServer(
    withEvents((_request, response) => {
      void (async () => {
        for (let at = 0; at < body.length; at += 1024 * 1024) await new Promise((sent) => response.write(body.subarray(at, at + 1024 * 1024), sent));
      })();
    }),
  );
  const memoryBefore = process.memoryUsage().heapUsed;
  let longestHoldMs = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    const now = performance.now();
    longestHoldMs = Math.max(longestHoldMs, now - last);
    last = now;
  }, 10);
  try {
    const { events, states, heard } = connectTo({ address: server.url });
    await heard(count);
    const memoryBytes = process.memoryUsage().heapUsed - memoryBefore;
    return { events, longestHoldMs, memoryBytes, isConnected: states.at(-1)?.status === 'connected' };
  } finally {
    clearInterval(beat);
  }
}

test('a hello of 25 MB that lists 175,934 conversations is left out quickly, and the next event still arrives', async () => {
  const huge = helloListing(175_934, SHORTEST);
  expect(huge.length / 1_000_000).toBeCloseTo(25, 0);

  const { events, longestHoldMs, memoryBytes, isConnected } = await receive(asData(FIRST) + huge + asData(LAST), 2);

  expect(events).toEqual([FIRST, LAST]);
  expect(isConnected).toBe(true);
  expect(longestHoldMs).toBeLessThan(LONGEST_HOLD_MS);
  expect(memoryBytes).toBeLessThan(MOST_MEMORY_BYTES);
}, 30_000);

test(`a hello that lists more conversations than a server keeps in all, ${String(MAX_SESSIONS)}, is left out, and one that lists them all arrives`, async () => {
  const { events } = await receive(asData(FIRST) + helloListing(MAX_SESSIONS + 1) + helloListing(MAX_SESSIONS) + asData(LAST), 3);

  expect(events.map((event) => (event.type === 'hello' ? event.sessions.length : null))).toEqual([0, MAX_SESSIONS, 0]);
}, 30_000);

test('a line without end is let go of as it grows, so it takes little memory, and the next event still arrives', async () => {
  const endless = `data: "${'x'.repeat(100 * 1024 * 1024)}`;

  const { events, longestHoldMs, memoryBytes, isConnected } = await receive(`${asData(FIRST)}${endless}\n\n${asData(LAST)}`, 2);

  expect(events).toEqual([FIRST, LAST]);
  expect(isConnected).toBe(true);
  expect(longestHoldMs).toBeLessThan(LONGEST_HOLD_MS);
  expect(memoryBytes).toBeLessThan(MOST_MEMORY_BYTES);
}, 60_000);

test('an event nested a million deep is left out, and the next event still arrives', async () => {
  const depth = 1_000_000;
  // Not in the list of conversations, where one that can't be read is left out alone (93).
  const nested = `data: {"type":"hello","sessions":[],"unansweredCallIds":${'['.repeat(depth)}${']'.repeat(depth)}}\n\n`;

  const { events, longestHoldMs, isConnected } = await receive(asData(FIRST) + nested + asData(LAST), 2);

  expect(events).toEqual([FIRST, LAST]);
  expect(isConnected).toBe(true);
  expect(longestHoldMs).toBeLessThan(LONGEST_HOLD_MS);
}, 30_000);

test('the largest event an honest server sends arrives whole: a file of 5 MB to write, all of it in characters that JSON doubles', async () => {
  const content = '"\n'.repeat(MAX_FILE_BYTES / 2);
  const call: ServerEvent = {
    type: 'tool_call',
    sessionId: '44444444-4444-4444-8444-444444444444',
    callId: '55555555-5555-4555-8555-555555555555',
    tool: 'write_file',
    args: { path: 'src/data.txt', content },
  };

  const { events } = await receive(asData(FIRST) + asData(call) + asData(LAST), 3);

  expect(events).toEqual([FIRST, call, LAST]);
}, 30_000);

test('words that an honest server keeps short arrive cut when they are far longer, and the event still arrives', async () => {
  const long = 'w'.repeat(1024 * 1024);
  const sessionId = '66666666-6666-4666-8666-666666666666';
  const listed = { type: 'session', sessionId, rev: 1, session: { ...SUMMARY, title: long, model: long, problem: long } };
  const failed = { type: 'item', sessionId, rev: 2, index: 1, item: { kind: 'error', text: 'Claude Code stopped.', said: long } };
  const step = { type: 'item', sessionId, rev: 3, index: 2, item: { kind: 'step', tool: long, target: long, status: 'done' } };
  const files = Array.from({ length: 12 }, (_, at) => ({ kind: 'text', name: `${String(at)}${long.slice(0, 5_000)}`, size: 1 }));
  const sent = { type: 'item', sessionId, rev: 4, index: 0, item: { kind: 'user', text: long, attachments: files } };

  const { events } = await receive([listed, failed, step, sent].map(asData).join(''), 4);

  const lengths = JSON.parse(JSON.stringify(events, (_key, value: unknown) => (typeof value === 'string' && value.length > 50 ? value.length : value))) as unknown;
  expect(lengths).toMatchObject([
    { session: { title: 1_001, model: 201, problem: 2_001 } },
    { item: { said: 2_001 } },
    { item: { tool: 101, target: 1_001 } },
    { item: { text: long.length, attachments: Array.from({ length: 10 }, () => ({ name: 101 })) } },
  ]);
}, 30_000);

/** One past the latest moment a date can hold, which is 8,640,000,000,000,000 milliseconds after 1970. */
const NO_DATE = 8_640_000_000_000_001;

test('a time that no date can hold, or a negative place or revision, leaves out its event, and the next event still arrives', async () => {
  const sessionId = '77777777-7777-4777-8777-777777777777';
  const tooLate = { type: 'session', sessionId, rev: 1, session: { ...SUMMARY, id: sessionId, updated: NO_DATE } };
  const tooEarly = { type: 'session', sessionId, rev: 2, session: { ...SUMMARY, id: sessionId, created: -1 } };
  const before = { type: 'item', sessionId, rev: 3, index: -1, item: { kind: 'assistant', text: 'Here.' } };
  const backwards = { type: 'delta', sessionId, rev: -1, text: 'Here.', startsOver: false };
  const lost = { type: 'session_deleted', sessionId, rev: -2 };

  const { events, isConnected } = await receive([FIRST, tooLate, tooEarly, before, backwards, lost, LAST].map(asData).join(''), 2);

  expect(events).toEqual([FIRST, LAST]);
  expect(isConnected).toBe(true);
}, 30_000);

test('a time that may be missing goes missing when no date can hold it, and its event arrives', async () => {
  const sessionId = '88888888-8888-4888-8888-888888888888';
  const limit = { kind: 'error', text: 'You reached your usage limit.', actor: 'user', cause: 'usageLimit' } as const;
  const failed = { type: 'item', sessionId, rev: 1, index: 0, item: { ...limit, resetsAt: NO_DATE } };

  const { events } = await receive(asData(failed), 1);

  expect(events).toEqual([{ ...failed, item: limit }]);
}, 30_000);

test('a hello that lists one conversation with a time no date can hold lists all the others', async () => {
  const good = { ...SUMMARY, id: '99999999-9999-4999-8999-999999999999' };
  const bad = { ...SUMMARY, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', updated: NO_DATE };
  const badId = { ...SUMMARY, id: 'not an ID' };
  const hello = { type: 'hello', sessions: [bad, good, badId], unansweredCallIds: [] };

  const { events } = await receive(asData(hello), 1);

  expect(events).toEqual([{ ...hello, sessions: [good] }]);
}, 30_000);

test('a note and the text of an error arrive cut when they are far longer than SidePiper writes them, and the event still arrives', async () => {
  const long = 'w'.repeat(1024 * 1024);
  const sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const note = { type: 'item', sessionId, rev: 1, index: 0, item: { kind: 'note', text: long } };
  const failed = { type: 'item', sessionId, rev: 2, index: 1, item: { kind: 'error', text: long } };

  const { events } = await receive([note, failed].map(asData).join(''), 2);

  expect(events.map((event) => (event.type === 'item' && 'text' in event.item ? event.item.text.length : null))).toEqual([2_001, 2_001]);
}, 30_000);

test('the models and efforts a server offers are cut to 100, each name to 200 and 100 characters', async () => {
  const models = Array.from({ length: 150 }, (_, at) => `${String(at)}${'m'.repeat(1_000)}`);
  const server = await startOddServer(withEvents((_request, response) => response.write(asData(FIRST)), always(200, JSON.stringify({ ...HEALTHY, models, otherModels: models, efforts: models }))));

  const { connection, reached } = connectTo({ address: server.url });
  await reached('connected');

  const lengths = ({ models, otherModels, efforts }: typeof connection.offer) => [models, otherModels, efforts].map((names) => names?.map(({ length }) => length));
  const cut = (length: number) => Array.from({ length: 100 }, () => length);
  expect(lengths(connection.offer)).toEqual([cut(201), cut(201), cut(101)]);
});
