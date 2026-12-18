// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { HistoryItem } from '@sidepiper/protocol';
import { afterEach, beforeAll, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { openRemembered, untilSame } from './support/onScreen';

afterEach(cleanup);

const VIEW_HEIGHT = 300;
const tops = new WeakMap<Element, number>();

/** jsdom draws nothing, so each entry is given a height from the length of its text, as a narrow panel would. */
function heightOf(element: Element): number {
  return 40 + 20 * Math.ceil(element.textContent.length / 40);
}

const isScroller = (element: Element) => element.getAttribute('aria-label') === 'Conversation';

beforeAll(() => {
  Object.defineProperties(HTMLElement.prototype, {
    clientHeight: {
      configurable: true,
      get(this: HTMLElement) {
        return isScroller(this) ? VIEW_HEIGHT : 0;
      },
    },
    scrollHeight: {
      configurable: true,
      get(this: HTMLElement) {
        if (!isScroller(this)) return 0;
        return Math.max(VIEW_HEIGHT, [...this.children].reduce((sum, child) => sum + heightOf(child), 0));
      },
    },
    scrollTop: {
      configurable: true,
      get(this: HTMLElement) {
        return tops.get(this) ?? 0;
      },
      // As in a browser: never past either end, and a scroll event when it moves.
      set(this: HTMLElement, value: number) {
        const top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
        if (top === this.scrollTop) return;
        tops.set(this, top);
        this.dispatchEvent(new Event('scroll'));
      },
    },
  });
});

const scroller = () => screen.getByRole('region', { name: 'Conversation' });
const distanceToEnd = () => scroller().scrollHeight - scroller().scrollTop - scroller().clientHeight;
const toNewest = () => screen.queryByRole('button', { name: 'Go to newest' });

/** Enough to scroll through. */
const LONG_HISTORY: HistoryItem[] = Array.from({ length: 10 }, (_item, index) => ({
  kind: index % 2 === 0 ? 'user' : 'assistant',
  text: `Entry ${index}. ${'Some words that take up room. '.repeat(4)}`,
}));

async function openWorking() {
  const opened = await openRemembered(LONG_HISTORY);
  opened.conversation.begin('Count');
  await untilSame(opened.conversation);
  return opened;
}

test('a conversation opens at its newest entry, and the view follows a growing reply', async () => {
  const { conversation } = await openWorking();
  expect(distanceToEnd()).toBe(0);

  for (let piece = 0; piece < 5; piece++) {
    conversation.write('More and more words, line after line. ');
    await untilSame(conversation);
    expect(distanceToEnd()).toBe(0);
  }
});

test('after the user scrolls up the view stays put, and a button leads back to the newest text', async () => {
  const user = userEvent.setup();
  const { conversation } = await openWorking();
  expect(toNewest()).toBeNull();

  scroller().scrollTop = 100;
  conversation.write('More and more words, line after line. '.repeat(3));
  await untilSame(conversation);
  expect(scroller().scrollTop).toBe(100);
  expect(toNewest()).not.toBeNull();

  await user.click(toNewest() ?? document.body);
  expect(distanceToEnd()).toBe(0);
  expect(toNewest()).toBeNull();
  conversation.write('Even more. '.repeat(10));
  await untilSame(conversation);
  expect(distanceToEnd()).toBe(0);
});

test('scrolling back to the end by hand follows the text again', async () => {
  const { conversation } = await openWorking();
  scroller().scrollTop = 0;
  conversation.write('More and more words, line after line. ');
  await untilSame(conversation);

  scroller().scrollTop = scroller().scrollHeight;
  conversation.write('Even more. '.repeat(10));

  await untilSame(conversation);
  expect(distanceToEnd()).toBe(0);
  expect(toNewest()).toBeNull();
});

test('sending a message goes back to the end and follows again', async () => {
  const user = userEvent.setup();
  const { server, conversation } = await openRemembered(LONG_HISTORY);
  scroller().scrollTop = 0;

  screen.getByRole('textbox').focus();
  await user.keyboard('Next{Enter}');
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  conversation.begin('Next');
  message.answer(200, { session: conversation.summary });
  conversation.write('A reply. '.repeat(20));

  await untilSame(conversation);
  expect(distanceToEnd()).toBe(0);
});

test('a panel drawn again keeps where the user had scrolled to, or keeps following', async () => {
  const { conversation } = await openWorking();
  scroller().scrollTop = 120;
  cleanup();
  render(<Conversation />);
  await untilSame(conversation);
  expect(scroller().scrollTop).toBe(120);

  scroller().scrollTop = scroller().scrollHeight;
  cleanup();
  conversation.write('Written while hidden. '.repeat(10));
  await settle();
  render(<Conversation />);
  await untilSame(conversation);
  expect(distanceToEnd()).toBe(0);
  await until(() => toNewest() === null);
});
