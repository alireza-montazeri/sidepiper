import { SessionAnswerSchema } from '@sidepiper/protocol';
import { expect, test, vi } from 'vitest';
import * as z from 'zod';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { createFakeClaude } from '../../../../test/fake-claude/createFakeClaude';
import { startTestServer, temporaryFolder } from '../../../server/test/support/testServer';
import { connectTo } from './support/connectTo';
import { HEALTHY, sayHello, startOddServer, withEvents } from './support/oddServer';

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;

/** Less than the 40 seconds of silence after which the connection counts as lost. */
const STEP = 35 * SECOND;

/** Moves the clock on in steps, so that the server's keep-alives arrive in between, as they would. */
async function wait(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= STEP) {
    await vi.advanceTimersByTimeAsync(Math.min(left, STEP));
    await settle();
  }
}

test('a sign-in that changes while connected shows by the hourly check, and the connection stays', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'none' });
  const server = await startTestServer({ claude: claude.program });
  const { claudes, states, reached } = connectTo({ address: server.url, key: server.key });
  await reached('connected');
  expect(claudes).toEqual([{ state: 'signedOut', version: '2.1.351' }]);

  await claude.imitate({ signIn: 'subscription' });
  await wait(HOUR - SECOND);
  expect(claudes, 'not asked again before the hour').toHaveLength(1);
  await wait(SECOND);
  await until(() => claudes.length === 2);

  expect(claudes.at(-1)).toEqual({ state: 'signedIn', version: '2.1.351', billing: 'subscription' });
  expect(states).toEqual([{ status: 'connecting' }, { status: 'connected' }]);
  // An hour in steps takes a few seconds of real time.
}, 30_000);

test('a reply that fails because Claude is signed out makes the connection ask again at once', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription' });
  const server = await startTestServer({ claude: claude.program });
  const { connection, claudes, reached } = connectTo({ address: server.url, key: server.key });
  await reached('connected');
  await claude.imitate({ signIn: 'none', reply: [{ fail: 'notSignedIn' }] });
  // The server keeps what Claude said for 10 seconds.
  await wait(10 * SECOND);

  const { session } = await connection.request({ method: 'POST', path: '/v1/sessions?project=project-one', body: { project: 'project-one', mode: 'chat' }, answer: SessionAnswerSchema });
  await connection.request({ method: 'POST', path: `/v1/sessions/${session.id}/messages?project=project-one`, body: { text: 'Hi' }, answer: z.object({}) });

  await until(() => claudes.length === 2);
  expect(claudes.at(-1)).toEqual({ state: 'signedOut', version: '2.1.351' });
});

test('Check again asks at once, and an answer that can not be read keeps the connection', async () => {
  controlClock();
  let claude: unknown = HEALTHY.claude;
  const server = await startOddServer(withEvents(sayHello, (_request, response) => response.end(JSON.stringify({ ...HEALTHY, claude }))));
  const { connection, claudes, states, reached } = connectTo({ address: server.url });
  await reached('connected');

  claude = { state: 'signedOut', version: '2.1.351' };
  await connection.checkClaude();
  claude = { state: 'somethingNew' };
  await connection.checkClaude();

  expect(claudes).toEqual([HEALTHY.claude, { state: 'signedOut', version: '2.1.351' }, { state: 'unchecked' }]);
  expect(states).toEqual([{ status: 'connecting' }, { status: 'connected' }]);
});
