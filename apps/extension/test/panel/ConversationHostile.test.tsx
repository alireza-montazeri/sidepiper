// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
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
