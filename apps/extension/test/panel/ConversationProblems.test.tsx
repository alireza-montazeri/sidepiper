// @vitest-environment jsdom
import './support/fakeVsCode';
import type { ErrorItem } from '@sidepiper/protocol';
import { cleanup, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { until } from '../../../../test/support/clock';
import { openRemembered } from './support/onScreen';

afterEach(cleanup);

const SIGNED_OUT: ErrorItem = {
  kind: 'error',
  text: "Claude Code on the server isn't signed in, or its sign-in has ended. Ask whoever set up the server to sign it in again, then send your message again.",
  actor: 'owner',
  cause: 'signedOut',
  said: 'Not logged in · Please run /login',
};

/** The last problem in the conversation, line by line, as it is on the screen. */
function lastProblem(): string[] {
  const problem = screen.getAllByRole('article', { name: 'Problem' }).at(-1);
  if (!problem) return [];
  return [...problem.querySelectorAll('p, button')].map(({ textContent }) => textContent);
}

test.each<[string, Date, Date]>([
  ['later today', new Date(2026, 11, 22, 9, 5), new Date(2026, 11, 22, 11, 37)],
  ['on another day, which it names', new Date(2026, 11, 22, 23, 5), new Date(2026, 11, 23, 1, 37)],
])('a usage limit says when it resets %s, in the time of this computer, and that nobody has to act', async (_case, now, reset) => {
  vi.useFakeTimers({ toFake: ['Date'], now });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { conversation } = await openRemembered();

  conversation.end('failed', {
    kind: 'error',
    text: 'The usage limit of the Claude plan on the server has been reached. Send your message again once it resets.',
    actor: 'nobody',
    cause: 'usageLimit',
    said: "You've hit your session limit · resets 3pm",
    resetsAt: reset.getTime(),
  });
  await until(() => screen.queryByRole('article', { name: 'Problem' }) !== null);

  const [summary, when, who, next] = lastProblem();
  expect([summary, who, next]).toEqual([
    'The usage limit of the Claude plan on the server has been reached.',
    'Nobody has to do anything. It passes by itself.',
    'Send your message again once it resets.',
  ]);
  // The language, the digits, the order of the date and the 12 or 24 hours are the computer's own.
  const time = reset.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (reset.getDate() === now.getDate()) expect(when).toBe(`It resets at ${time}.`);
  else {
    expect(when).toMatch(/^It resets on .+, at .+\.$/);
    expect(when?.endsWith(`, at ${time}.`)).toBe(true);
    expect(when?.slice(0, -time.length)).toContain(new Intl.DateTimeFormat(undefined, { day: 'numeric' }).format(reset));
  }
});

test("a screen reader is told the problem once, with when it resets, but not Claude Code's words", async () => {
  // At noon, so that the reset an hour later is on the same day whenever the test runs.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 22, 12) });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { conversation } = await openRemembered();
  const resetsAt = Date.now() + 60 * 60 * 1000;

  conversation.end('failed', { ...SIGNED_OUT, actor: 'nobody', cause: 'usageLimit', resetsAt });
  await until(() => screen.queryByRole('article', { name: 'Problem' }) !== null);
  conversation.add({ kind: 'note', text: 'Stopped.' });
  await until(() => screen.queryByRole('article', { name: 'Note' }) !== null);

  const announced = [...screen.getByRole('log', { name: 'New messages' }).children].map(({ textContent }) => textContent);
  const reset = lastProblem()[1];
  expect(announced).toEqual([`Problem: ${SIGNED_OUT.text} ${reset ?? ''}`, 'Note: Stopped.']);
});

test("Claude Code's words under Details show a code for each character that shows as nothing or turns the text around", async () => {
  const user = userEvent.setup();
  const { conversation } = await openRemembered();

  conversation.end('failed', { ...SIGNED_OUT, said: 'Not logged in \u202e· Please run /login\u2060' });
  await until(() => screen.queryByRole('article', { name: 'Problem' }) !== null);
  await user.click(within(screen.getByRole('article', { name: 'Problem' })).getByRole('button', { name: 'Details' }));

  expect(lastProblem().at(-2)).toBe('Not logged in \\u{202e}· Please run /login\\u{2060}');
});

test("a failed reply says what happened, who acts and what to do next, and keeps Claude Code's words under Details, closed", async () => {
  const user = userEvent.setup();
  const { conversation } = await openRemembered();

  conversation.end('failed', SIGNED_OUT);
  await until(() => screen.queryByRole('article', { name: 'Problem' }) !== null);

  expect(lastProblem()).toEqual([
    "Claude Code on the server isn't signed in, or its sign-in has ended.",
    'Only whoever set up the server can fix this.',
    'Ask whoever set up the server to sign it in again, then send your message again.',
    'Details',
    'Copy details for support',
  ]);
  const details = within(screen.getByRole('article', { name: 'Problem' })).getByRole('button', { name: 'Details' });
  expect(details.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText(/Please run \/login/)).toBeNull();

  details.focus();
  await user.keyboard('{Enter}');
  expect(details.getAttribute('aria-expanded')).toBe('true');
  expect(lastProblem().at(-2)).toBe('Not logged in · Please run /login');
  await user.keyboard(' ');
  expect(screen.queryByText(/Please run \/login/)).toBeNull();
});
