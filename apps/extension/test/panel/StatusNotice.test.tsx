// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { StatusNotice } from '../../panel/status/StatusNotice';
import * as problems from '../../src/connection/problems';
import type { ServerAddress } from '../../src/connection/serverAddress';
import type { ConnectionView, ExtensionMessage } from '../../src/panel/messages';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const ADDRESS: ServerAddress = { url: 'http://192.168.1.20:8765', name: '192.168.1.20:8765', warnUnencrypted: true };
const SERVER = { name: ADDRESS.name, warnUnencrypted: true };

type ClaudeView = Extract<ConnectionView, { status: 'connected' }>['claude'];

/** Signed in to a Claude plan, with nothing to warn of. */
const SIGNED_IN = { state: 'signedIn', billing: 'subscription', signInEnds: null, isBillingSeen: false } as const satisfies ClaudeView;

const connected = (claude: ClaudeView, isKeySaved = true): ConnectionView => ({ status: 'connected', server: SERVER, isKeySaved, claude });

const WHO = /^(You can fix this yourself|Only whoever set up the server can fix this|Nobody has to do anything\. It passes by itself)\.$/;

/** The notice, line by line. */
function noticeLines(): string[] {
  const notice = screen.queryByRole('status', { name: 'Notice' });
  return notice ? [...notice.querySelectorAll('p')].map(({ textContent }) => textContent) : [];
}

/** Each problem the extension can name, as SidePiper would make it. */
const everyProblem = Object.entries(problems).flatMap(([name, make]) =>
  typeof make === 'function' && name !== 'ProblemError' ? [[name, (make as (address: ServerAddress & URL) => problems.Problem)(Object.assign(new URL(ADDRESS.url), ADDRESS))] as const] : [],
);

test.each(everyProblem)('the connection problem %s says what happened, who acts and what to do next', (_name, problem) => {
  render(<StatusNotice connection={{ status: 'stopped', server: SERVER, problem }} />);

  const [summary, who, next] = noticeLines();
  expect(summary).toBe(problem.summary);
  expect(who).toMatch(WHO);
  expect(next).not.toBe('');
  expect(screen.getByRole('button', { name: 'Copy details for support' })).toBeDefined();
});

test.each<[string, ClaudeView, RegExp, RegExp]>([
  ['not installed', { state: 'notInstalled' }, /isn't installed on the server/, /Only whoever set up the server/],
  ['not signed in', { state: 'signedOut' }, /isn't signed in on the server/, /Only whoever set up the server/],
  ['unknown', { state: 'unknown' }, /couldn't check Claude Code on the server/, /Only whoever set up the server/],
])('Claude Code that is %s on the server says so, who acts and what to do next', (_case, claude, summary, who) => {
  render(<StatusNotice connection={{ status: 'connected', server: SERVER, isKeySaved: true, claude }} />);

  const [shown, whoActs, next] = noticeLines();
  expect(shown).toMatch(summary);
  expect(whoActs).toMatch(who);
  expect(next).toMatch(/\.$/);
  expect(screen.getByRole('button', { name: 'Check again' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Copy details for support' })).toBeDefined();
});

/** The buttons of the notice, in the order the keyboard reaches them. */
const noticeButtons = () => within(screen.getByRole('status', { name: 'Notice' })).queryAllByRole('button').map(({ textContent }) => textContent);

test.each<[string, ConnectionView, string[]]>([
  ['the connection stopped', { status: 'stopped', server: SERVER, problem: problems.serverOff(ADDRESS) }, ['Try again', 'Change server', 'Copy details for support']],
  ['SidePiper reconnecting', { status: 'reconnecting', server: SERVER, problem: problems.serverOff(ADDRESS) }, ['Change server', 'Copy details for support']],
  ['Claude not signed in', connected({ state: 'signedOut' }), ['Check again', 'Copy details for support']],
])('with %s, the keyboard reaches what can solve it first, and Copy details last', (_case, connection, buttons) => {
  render(<StatusNotice connection={connection} />);

  expect(noticeButtons()).toEqual(buttons);
});

test('only the most important problem shows: the connection, then Claude, then the key that VS Code could not save', () => {
  const signedOut = { state: 'signedOut' } as const;
  const { rerender } = render(<StatusNotice connection={{ status: 'reconnecting', server: SERVER, problem: problems.serverOff(ADDRESS) }} />);
  expect(noticeLines()[0]).toMatch(/is off or can't be reached/);

  rerender(<StatusNotice connection={{ status: 'connected', server: SERVER, isKeySaved: false, claude: signedOut }} />);
  expect(noticeLines()[0]).toMatch(/isn't signed in/);

  rerender(<StatusNotice connection={{ status: 'connected', server: SERVER, isKeySaved: false, claude: SIGNED_IN }} />);
  expect(noticeLines()[0]).toMatch(/couldn't save your access key/);

  rerender(<StatusNotice connection={{ status: 'connected', server: SERVER, isKeySaved: true, claude: SIGNED_IN }} />);
  expect(noticeLines()).toEqual([]);
});

test('Check again asks the server at once, the notice goes once Claude is signed in, and a check with the same answer is not announced again', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  server.claude = { state: 'signedOut', version: '2.1.351' };
  await openSidePiper(server);
  render(<StatusNotice />);
  await until(() => noticeLines().length > 0);
  const notice = screen.getByRole('status', { name: 'Notice' });
  const checks = server.healthChecks;

  await user.click(within(notice).getByRole('button', { name: 'Check again' }));
  await until(() => server.healthChecks === checks + 1);
  await settle();
  expect(screen.getByRole('status', { name: 'Notice' }), 'the same notice, so it is not said again').toBe(notice);
  expect(noticeLines()[0]).toMatch(/isn't signed in/);

  server.claude = { state: 'signedIn', version: '2.1.351', billing: 'subscription' };
  await user.click(within(notice).getByRole('button', { name: 'Check again' }));
  await until(() => noticeLines().length === 0);
});

const DAY = 24 * 60 * 60 * 1000;

/** A sign-in that can end this many days from now at the earliest, and three days later at the latest, as Claude says. */
const endingIn = (days: number): ClaudeView => {
  const earliest = Date.now() + days * DAY;
  return { ...SIGNED_IN, signInEnds: { earliest, latest: earliest + 3 * DAY } };
};

test('the end of the sign-in is warned of a week before the earlier date, which it names, and from that date on it can end any day now', () => {
  // A day on which neither date's number is a part of the other's, as 3 is of 31.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 10, 12) });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { rerender } = render(<StatusNotice connection={connected(endingIn(7.1))} />);
  expect(noticeLines(), 'more than a week ahead').toEqual([]);

  const soon = endingIn(6);
  rerender(<StatusNotice connection={connected(soon)} />);
  const [summary, who, next] = noticeLines();
  const earliest = soon.state === 'signedIn' && soon.signInEnds ? new Date(soon.signInEnds.earliest) : new Date(Number.NaN);
  expect(summary).toMatch(/^Claude Code's sign-in on the server ends soon, on /);
  // In this computer's own language, digits and calendar.
  const dayOf = (date: Date) => new Intl.DateTimeFormat(undefined, { day: 'numeric' }).format(date);
  expect(summary, 'the day of the earlier date, in the format of this computer').toContain(dayOf(earliest));
  expect(summary).not.toContain(dayOf(new Date(earliest.getTime() + 3 * DAY)));
  expect(who).toBe('Only whoever set up the server can fix this.');
  expect(next).toMatch(/^Ask whoever set up the server to sign Claude Code in again/);

  rerender(<StatusNotice connection={connected(endingIn(-0.1))} />);
  expect(noticeLines()[0]).toBe("Claude Code's sign-in on the server can end any day now.");
  expect(noticeLines()[2]).toMatch(/^Ask whoever set up the server to sign Claude Code in again/);
  expect(screen.queryByRole('button', { name: /Check again|OK/ }), 'nothing to press: it goes once Claude is signed in again').toBeNull();
});

test('an older server, which says nothing of the end, is connected to and warns of nothing', async () => {
  const server = await startScriptedServer();
  server.claude = { state: 'signedIn', version: '2.1.351', billing: 'subscription' };
  let shown: ConnectionView | undefined;
  const listen = ({ data }: MessageEvent<ExtensionMessage>) => {
    if (data.type === 'state') shown = data.state.connection;
  };
  window.addEventListener('message', listen);
  onTestFinished(() => {
    window.removeEventListener('message', listen);
  });
  await openSidePiper(server);
  render(<StatusNotice />);
  await until(() => shown?.status === 'connected');
  await settle();

  expect(noticeLines()).toEqual([]);
});

test.each([
  ['an API key', 'apiKey', /^Claude Code on the server uses an API key\./],
  ['a way SidePiper can not name', 'other', /^Claude Code on the server is signed in in a way SidePiper can't name, such as through a cloud provider\./],
] as const)('billing through %s is told until OK, and comes back only for another billing or server', async (_case, billing, summary) => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  server.claude = { state: 'signedIn', version: '2.1.351', billing };
  const running = await openSidePiper(server);
  render(<StatusNotice />);
  await until(() => noticeLines().length > 0);
  expect(noticeLines()[0]).toMatch(summary);
  expect(noticeLines().at(-1)).toMatch(/\.$/);

  await user.click(screen.getByRole('button', { name: 'OK' }));
  await until(() => noticeLines().length === 0);
  cleanup();
  const again = await running.restart();
  render(<StatusNotice />);
  await until(() => screen.queryByRole('status', { name: 'Notice' }) !== null);
  await settle();
  expect(noticeLines(), 'still put away after VS Code starts again').toEqual([]);

  cleanup();
  server.claude = { state: 'signedIn', version: '2.1.351', billing: billing === 'apiKey' ? 'other' : 'apiKey' };
  const changed = await again.restart();
  render(<StatusNotice />);
  await until(() => noticeLines().length > 0);
  const otherBilling = noticeLines()[0];
  expect(otherBilling, 'the other billing').not.toMatch(summary);

  await user.click(screen.getByRole('button', { name: 'OK' }));
  await until(() => noticeLines().length === 0);
  cleanup();
  const other = await startScriptedServer();
  other.claude = server.claude;
  changed.kept.server = { address: other.url, key: other.key };
  await changed.restart();
  render(<StatusNotice />);
  await until(() => noticeLines().length > 0);
  expect(noticeLines()[0], 'another server').toBe(otherBilling);
});

test('the most important notice shows first: Claude not ready, then the end of the sign-in, then billing, then the key', () => {
  const { rerender } = render(<StatusNotice connection={connected({ state: 'signedOut' }, false)} />);
  expect(noticeLines()[0]).toMatch(/isn't signed in/);

  const ending = endingIn(1);
  rerender(<StatusNotice connection={connected({ ...ending, billing: 'other' } as ClaudeView, false)} />);
  expect(noticeLines()[0]).toMatch(/sign-in on the server ends soon/);

  rerender(<StatusNotice connection={connected({ ...SIGNED_IN, billing: 'apiKey' }, false)} />);
  expect(noticeLines()[0]).toMatch(/uses an API key/);

  rerender(<StatusNotice connection={connected({ ...SIGNED_IN, billing: 'apiKey', isBillingSeen: true }, false)} />);
  expect(noticeLines()[0]).toMatch(/couldn't save your access key/);
});
