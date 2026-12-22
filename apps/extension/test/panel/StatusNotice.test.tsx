// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { StatusNotice } from '../../panel/status/StatusNotice';
import * as problems from '../../src/connection/problems';
import type { ServerAddress } from '../../src/connection/serverAddress';
import type { ConnectionView } from '../../src/panel/messages';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const ADDRESS: ServerAddress = { url: 'http://192.168.1.20:8765', name: '192.168.1.20:8765', warnUnencrypted: true };
const SERVER = { name: ADDRESS.name, warnUnencrypted: true };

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
});

test.each<[string, Extract<ConnectionView, { status: 'connected' }>['claude'], RegExp, RegExp]>([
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
});

test('only the most important problem shows: the connection, then Claude, then the key that VS Code could not save', () => {
  const signedOut = { state: 'signedOut' } as const;
  const { rerender } = render(<StatusNotice connection={{ status: 'reconnecting', server: SERVER, problem: problems.serverOff(ADDRESS) }} />);
  expect(noticeLines()[0]).toMatch(/is off or can't be reached/);

  rerender(<StatusNotice connection={{ status: 'connected', server: SERVER, isKeySaved: false, claude: signedOut }} />);
  expect(noticeLines()[0]).toMatch(/isn't signed in/);

  rerender(<StatusNotice connection={{ status: 'connected', server: SERVER, isKeySaved: false, claude: { state: 'signedIn', billing: 'subscription' } }} />);
  expect(noticeLines()[0]).toMatch(/couldn't save your access key/);

  rerender(<StatusNotice connection={{ status: 'connected', server: SERVER, isKeySaved: true, claude: { state: 'signedIn', billing: 'subscription' } }} />);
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
