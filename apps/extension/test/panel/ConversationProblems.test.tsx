// @vitest-environment jsdom
import './support/fakeVsCode';
import type { ErrorItem } from '@sidepiper/protocol';
import { cleanup, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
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

test('a usage limit says when it resets, in the time of this computer, and that nobody has to act', async () => {
  const { conversation } = await openRemembered();
  // In two hours, at 37 minutes past, so that a time in seconds, or in another zone, would show otherwise.
  const resetsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).setMinutes(37, 0, 0);

  conversation.end('failed', {
    kind: 'error',
    text: 'The usage limit of the Claude plan on the server has been reached. Send your message again once it resets.',
    actor: 'nobody',
    cause: 'usageLimit',
    said: "You've hit your session limit · resets 3pm",
    resetsAt,
  });
  await until(() => screen.queryByRole('article', { name: 'Problem' }) !== null);

  const [summary, reset, who, next] = lastProblem();
  expect([summary, who, next]).toEqual([
    'The usage limit of the Claude plan on the server has been reached.',
    'Nobody has to do anything. It passes by itself.',
    'Send your message again once it resets.',
  ]);
  const shown = /^It resets (on [^,]+, )?at (\d{1,2})[:.](\d{2})/.exec(reset ?? '');
  const hour = new Date(resetsAt).getHours();
  expect([Number(shown?.[2]) % 12, shown?.[3]]).toEqual([hour % 12, '37']);
});

test("a screen reader is told the problem once, with when it resets, but not Claude Code's words", async () => {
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
