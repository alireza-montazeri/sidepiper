// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { HistoryItem } from '@sidepiper/protocol';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { openSidePiper } from './support/openSidePiper';
import { openRemembered, reconnect, serverShows, shownEntries, untilSame } from './support/onScreen';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const VIEW_HEIGHT = 300;
const tops = new WeakMap<Element, number>();

/** jsdom draws nothing, so each entry is given a height from the length of its text, as a narrow panel would. */
function heightOf(element: Element): number {
  return 40 + 20 * Math.ceil(element.textContent.length / 40);
}

const isScroller = (element: Element) => element.getAttribute('aria-label') === 'Conversation';
/** As in a browser, a hidden element has no size, and keeps where it was scrolled to for when it is shown again. */
const isHidden = (element: Element) => element.closest('[hidden]') !== null;

beforeAll(() => {
  Object.defineProperties(HTMLElement.prototype, {
    clientHeight: {
      configurable: true,
      get(this: HTMLElement) {
        return isScroller(this) && !isHidden(this) ? VIEW_HEIGHT : 0;
      },
    },
    scrollHeight: {
      configurable: true,
      get(this: HTMLElement) {
        if (!isScroller(this) || isHidden(this)) return 0;
        return Math.max(VIEW_HEIGHT, [...this.children].reduce((sum, child) => sum + heightOf(child), 0));
      },
    },
    scrollTop: {
      configurable: true,
      get(this: HTMLElement) {
        return isHidden(this) ? 0 : (tops.get(this) ?? 0);
      },
      // As in a browser: never past either end, and a scroll event when it moves.
      set(this: HTMLElement, value: number) {
        if (isHidden(this)) return;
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

const WHILE_AWAY = 'Written while on another tab. '.repeat(20);

/** A hidden tab has no roles to find it by. */
const untilDrawnWhileHidden = (text: string) => until(() => document.body.textContent.includes(text.trim()));

/** As the tabs do it. */
function ChatTab({ isShown }: { readonly isShown: boolean }) {
  return (
    <div hidden={!isShown}>
      <Conversation isShown={isShown} />
    </div>
  );
}

test('a reply that grows while the Chat tab is hidden is at its end when the tab is shown again', async () => {
  const { conversation } = await openWorking();
  cleanup();
  const { rerender } = render(<ChatTab isShown />);
  await untilSame(conversation);
  expect(distanceToEnd()).toBe(0);

  rerender(<ChatTab isShown={false} />);
  conversation.write(WHILE_AWAY);
  await untilDrawnWhileHidden(WHILE_AWAY);
  rerender(<ChatTab isShown />);

  expect(distanceToEnd()).toBe(0);
  expect(toNewest()).toBeNull();
});

test('after the user scrolled up, a reply that grows while the Chat tab is hidden leaves the view where it was', async () => {
  const { conversation } = await openWorking();
  cleanup();
  const { rerender } = render(<ChatTab isShown />);
  await untilSame(conversation);
  scroller().scrollTop = 100;

  rerender(<ChatTab isShown={false} />);
  conversation.write(WHILE_AWAY);
  await untilDrawnWhileHidden(WHILE_AWAY);
  rerender(<ChatTab isShown />);

  expect(scroller().scrollTop).toBe(100);
  await until(() => toNewest() !== null);
});

/** 120,000 characters, and the panel draws 50,000 at first. */
const VERY_LONG_HISTORY: HistoryItem[] = Array.from({ length: 12 }, (_item, index) => ({
  kind: index % 2 === 0 ? 'user' : 'assistant',
  text: `Entry ${index}. ${'x'.repeat(9_990)}`,
}));

/** Like openRemembered, without waiting for every entry. */
async function openVeryLong() {
  const server = await startScriptedServer();
  const conversation = server.conversation(VERY_LONG_HISTORY);
  await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  await server.answerLoad(conversation);
  await until(() => shownEntries().length > 0);
  return { server, conversation, newest: (count: number) => serverShows(conversation.contents()).slice(-count) };
}

const showEarlier = () => screen.queryByRole('button', { name: 'Show earlier messages' });

test('a very long conversation opens with its newest entries, and draws earlier ones when asked', async () => {
  const user = userEvent.setup();
  const { newest } = await openVeryLong();
  expect(shownEntries()).toEqual(newest(5));

  await user.click(showEarlier() ?? document.body);
  expect(shownEntries()).toEqual(newest(10));
  await user.click(showEarlier() ?? document.body);
  expect(shownEntries()).toEqual(newest(12));

  expect(showEarlier()).toBeNull();
  // The button is gone, and the keyboard focus would be nowhere.
  expect(document.activeElement).toBe(scroller());
});

test('drawing earlier entries leaves the entries on screen where they were', async () => {
  const user = userEvent.setup();
  await openVeryLong();
  scroller().scrollTop = 0;
  const fromEnd = distanceToEnd();

  await user.click(showEarlier() ?? document.body);

  expect(scroller().scrollTop).toBeGreaterThan(0);
  expect(distanceToEnd()).toBe(fromEnd);
});

test('a panel drawn again still shows the earlier entries the user asked for', async () => {
  const user = userEvent.setup();
  const { newest } = await openVeryLong();
  await user.click(showEarlier() ?? document.body);

  cleanup();
  render(<Conversation />);
  await until(() => shownEntries().length > 0);
  expect(shownEntries()).toEqual(newest(10));
});

test('a very long conversation that comes back shorter, as after a server crash, shows its newest entries', async () => {
  controlClock();
  const { server, conversation } = await openVeryLong();
  conversation.miss(() => {
    conversation.history.splice(0, 9);
    conversation.rev += 10;
  });

  await reconnect(server);
  await server.answerLoad(conversation);

  await untilSame(conversation);
});

test('scrolling saves where the user is a few times a second, not at every step', async () => {
  controlClock();
  const { conversation } = await openWorking();
  const savesBefore = fakeVsCode.saves;

  for (let top = 1; top <= 50; top++) scroller().scrollTop = top;
  expect(fakeVsCode.saves - savesBefore).toBeLessThanOrEqual(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fakeVsCode.saves - savesBefore).toBeLessThanOrEqual(2);

  cleanup();
  render(<Conversation />);
  await untilSame(conversation);
  expect(scroller().scrollTop).toBe(50);
});
