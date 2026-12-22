// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MAX_EVENT_LENGTH } from '@sidepiper/protocol';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { shownEntries, untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

// What a server that was taken over sends to blank or freeze the panel. Each time the panel goes on working, and the next
// honest event shows.

afterEach(cleanup);

/** One past the latest moment a date can hold, which is 8,640,000,000,000,000 milliseconds after 1970. */
const NO_DATE = 8_640_000_000_000_001;

const asData = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

test('a conversation listed with a time no date can hold is left out of the list, and the others still show', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const cats = server.conversation([{ kind: 'user', text: 'About cats' }]);
  server.conversation([{ kind: 'user', text: 'About dogs' }], { updated: NO_DATE });
  await openSidePiper(server, { remembered: cats.id });
  render(<Conversation />);
  await server.answerLoad(cats);
  await untilSame(cats);

  await user.click(screen.getByRole('button', { name: 'Conversations' }));

  const list = screen.getByRole('region', { name: 'Conversations in this folder' });
  expect(within(list).getAllByRole('button', { name: /^About/ }).map(({ textContent }) => textContent)).toEqual([expect.stringContaining('About cats')]);
});

test('an entry at a negative place is left out, and the next honest entry shows', async () => {
  const server = await startScriptedServer();
  const cats = server.conversation([
    { kind: 'user', text: 'About cats' },
    { kind: 'assistant', text: 'Cats sleep a lot.' },
  ]);
  await openSidePiper(server, { remembered: cats.id });
  render(<Conversation />);
  await server.answerLoad(cats);
  await untilSame(cats);
  const rev = cats.rev;

  const next = { kind: 'assistant', text: 'They also play.' } as const;
  const before = { type: 'item', sessionId: cats.id, rev: rev + 1, index: -1, item: { kind: 'assistant', text: 'Before everything.' } };
  const honest = { type: 'item', sessionId: cats.id, rev: rev + 2, index: 2, item: next };
  cats.miss(() => {
    cats.history.push(next);
    cats.rev = rev + 2;
  });
  server.pushRaw(asData(before) + asData(honest));
  // The event left out is a revision missed, so the conversation loads again.
  await server.answerLoad(cats);

  await untilSame(cats);
  expect(shownEntries().map(({ text }) => text)).toEqual(['About cats', 'Cats sleep a lot.', 'They also play.']);
});

/** The longest the extension and the panel may go without getting to do anything else (DESIGN section 4). */
const LONGEST_HOLD_MS = 2_000;

/** Measures how long the program is held up at most, until it is stopped. */
function measureHolds(): { stop: () => number } {
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 10);
  return {
    stop() {
      clearInterval(beat);
      return longest;
    },
  };
}

test('a reply written without end stops growing past what an honest conversation can hold, nothing is held up, and the next honest event shows', async () => {
  const server = await startScriptedServer();
  const cats = server.conversation([{ kind: 'user', text: 'About cats' }], { status: 'working' });
  await openSidePiper(server, { remembered: cats.id });
  render(<Conversation />);
  await server.answerLoad(cats);
  await untilSame(cats);
  const rev = cats.rev;
  const holds = measureHolds();

  // Forty pieces, each as long as one event may be.
  const piece = 'x'.repeat(MAX_EVENT_LENGTH - 200);
  const load = server.next('GET', `/v1/sessions/${cats.id}`);
  for (let at = 1; at <= 40; at += 1) {
    server.pushRaw(`data: {"type":"delta","sessionId":"${cats.id}","rev":${String(rev + at)},"text":"${piece}","startsOver":false}\n\n`);
    await settle();
  }
  // The server is honest again: the reply has ended.
  cats.miss(() => {
    cats.history.push({ kind: 'assistant', text: 'Cats sleep a lot.' });
    cats.summary = { ...cats.summary, status: 'idle', lastRequest: 'completed' };
    cats.rev = rev + 40;
  });
  (await load).answer(200, cats.contents());
  cats.add({ kind: 'note', text: 'Stopped.' });

  await untilSame(cats);
  expect(holds.stop()).toBeLessThan(LONGEST_HOLD_MS);
  expect(shownEntries().map(({ text }) => text)).toEqual(['About cats', 'Cats sleep a lot.', 'Stopped.']);
}, 120_000);

test('the longest reply an honest server sends arrives whole, after a conversation almost as long as it may be', async () => {
  const server = await startScriptedServer();
  // Just under the 10 MB a conversation may have before it takes no more messages.
  const cats = server.conversation([
    { kind: 'user', text: 'About cats' },
    { kind: 'assistant', text: 'c'.repeat(9_900_000) },
    { kind: 'user', text: 'Tell me more' },
  ]);
  await openSidePiper(server, { remembered: cats.id });
  render(<Conversation />);
  await server.answerLoad(cats);
  // Only the end of a long conversation is drawn at first.
  const last = () => shownEntries().at(-1);
  await until(() => last()?.text === 'Tell me more');

  // Far more than Claude writes in one reply, the reply that may go past the conversation's limit.
  const reply = 'm'.repeat(3_000_000);
  for (let at = 0; at < reply.length; at += 1_000_000) cats.write(reply.slice(at, at + 1_000_000));
  await until(() => last()?.text.length === reply.length);
  cats.add({ kind: 'assistant', text: reply });

  await until(() => screen.queryByRole('article', { busy: true }) === null);
  expect(last()).toEqual({ label: 'Claude', text: reply });
}, 60_000);
