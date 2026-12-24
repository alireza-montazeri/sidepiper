import { request } from 'node:http';
import { join } from 'node:path';
import { HealthSchema, PROTOCOL_VERSION, type Health } from '@sidepiper/protocol';
import { expect, test, vi } from 'vitest';
import { createFakeClaude, type FakeClaude } from '../../../test/fake-claude/createFakeClaude';
import { controlClock, until } from '../../../test/support/clock';
import extensionManifest from '../../extension/package.json';
import { bearer, send } from './support/send';
import { startTestServer, temporaryFolder, type TestServer } from './support/testServer';

/** Returns everything that was sent, so comparing it also shows account details that should have been left out. */
async function health(server: TestServer): Promise<Health> {
  const answer = await send(server.url, '/v1/health', { headers: bearer(server.key) });
  expect(answer.status).toBe(200);
  const body = JSON.parse(answer.body) as Health;
  HealthSchema.parse(body);
  return body;
}

test('health names the server, its versions, the models, the efforts and the state of Claude', async () => {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription' });
  const server = await startTestServer({ claude: claude.program });

  expect(await health(server)).toEqual({
    name: 'sidepiper',
    version: extensionManifest.version,
    protocol: PROTOCOL_VERSION,
    models: ['sonnet', 'opus', 'haiku'],
    otherModels: ['fable', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8'],
    efforts: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
    autoMode: true,
    skills: expect.arrayContaining([{ name: 'simplify', description: 'Clean up the changed code without changing behavior', hint: '[<target>]' }]) as unknown,
    claude: { state: 'signedIn', version: '2.1.351', billing: 'subscription' },
  });
});

const DAY = 24 * 60 * 60 * 1000;

test("a sign-in that ends says between which dates, as Claude Code's own words do, and no account detail goes with it", async () => {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', loginExpiresAt: '2027-01-15T21:23:47.152Z' });
  const server = await startTestServer({ claude: claude.program });

  const answer = await health(server);
  const latest = Date.UTC(2027, 0, 15, 21, 23, 47, 152);
  expect(answer.claude).toEqual({ state: 'signedIn', version: '2.1.351', billing: 'subscription', signInEnds: { earliest: latest - 3 * DAY, latest } });
  expect(JSON.stringify(answer)).not.toMatch(/fake-account|fake-organisation|Fake Owner|fake-owner/i);
});

test.each([
  ['words', 'next week'],
  ['a number', 1_800_000_000],
  ['a date without a time', '2027-01-15'],
])('a sign-in end that can not be read (%s) is left out, never guessed', async (_case, loginExpiresAt) => {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', loginExpiresAt });
  const server = await startTestServer({ claude: claude.program });

  expect((await health(server)).claude).toEqual({ state: 'signedIn', version: '2.1.351', billing: 'subscription' });
});

test.each([
  ['an API key', 'apiKey', { state: 'signedIn', billing: 'apiKey' }],
  ['a program that hands out API keys', 'apiKeyHelper', { state: 'signedIn', billing: 'apiKey' }],
  ['a cloud provider', 'cloudProvider', { state: 'signedIn', billing: 'other' }],
  ['a way SidePiper does not know', 'somethingNew', { state: 'signedIn', billing: 'other' }],
  ['nothing', 'none', { state: 'signedOut' }],
] as const)('signed in with %s', async (_description, signIn, expected) => {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn });
  const server = await startTestServer({ claude: claude.program });

  expect((await health(server)).claude).toEqual({ version: '2.1.351', ...expected });
});

test('an API key in the owner\'s Claude settings does not count, because conversations leave those settings out', async () => {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'none', apiKeyInUserSettings: true });
  const server = await startTestServer({ claude: claude.program });

  expect((await health(server)).claude).toEqual({ state: 'signedOut', version: '2.1.351' });
});

test('a server without Claude says so', async () => {
  const server = await startTestServer({ claude: { command: join(await temporaryFolder(), 'claude'), args: [] } });

  expect((await health(server)).claude).toEqual({ state: 'notInstalled' });
});

test.each(['notJson', 'otherFormat'] as const)('an answer SidePiper cannot read (%s) is not called signed out', async (fault) => {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', fault });
  const server = await startTestServer({ claude: claude.program });

  expect((await health(server)).claude).toEqual({ state: 'unknown', version: '2.1.351' });
});

test('requests close together start one check between them, and a new sign-in shows up within 10 seconds', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'none' });
  const server = await startTestServer({ claude: claude.program });

  await Promise.all([health(server), health(server), health(server)]);
  expect((await health(server)).claude).toMatchObject({ state: 'signedOut' });
  const questions = (await claude.calls()).map(({ args }) => args.at(-1));
  // The last two are about its skills.
  expect(questions.sort()).toEqual(['--version', 'status', '--json', '--no-session-persistence'].sort());

  await claude.imitate({ signIn: 'subscription' });
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await health(server)).claude).toMatchObject({ state: 'signedIn' });
});

test('a Claude that never answers holds health up for 10 seconds at most, and is not left running', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', fault: 'hangs' });
  const server = await startTestServer({ claude: claude.program });

  const answer = health(server);
  await until(async () => (await claude.calls()).length === 3);
  await vi.advanceTimersByTimeAsync(10_000);

  expect((await answer).claude).toEqual({ state: 'unknown', version: null });
  await until(() => hasEnded(claude));
});

test('stopping the server also ends a Claude that has not answered yet', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', fault: 'hangs' });
  const server = await startTestServer({ claude: claude.program });
  const cutOff = expect(health(server)).rejects.toThrow();
  await until(async () => (await claude.calls()).length === 3);

  await server.close();

  await cutOff;
  await until(() => hasEnded(claude));
});

async function hasEnded(claude: FakeClaude): Promise<boolean> {
  return (await claude.running()).length === 0;
}

test.each([
  ['health', '/v1/health', true, 200],
  ['the event stream', '/v1/events?project=project-one', true, 200],
  ['an address that does not exist', '/v1/no-such-address', true, 404],
  ['a request without the key', '/v1/health', false, 401],
  ['an address that is not valid', '//', true, 400],
])('the answer to %s is never kept by a proxy or browser, nor read as another kind of file', async (_case, path, withKey, status) => {
  const server = await startTestServer();
  const controller = new AbortController();

  const answer = await new Promise<{ status: number | undefined; headers: Record<string, unknown> }>((resolve, reject) => {
    const outgoing = request(`${server.url}${path}`, { headers: withKey ? bearer(server.key) : {}, agent: false, signal: controller.signal }, (incoming) => {
      resolve({ status: incoming.statusCode, headers: incoming.headers });
      controller.abort();
    });
    outgoing.on('error', (error) => {
      if (!controller.signal.aborted) reject(error);
    });
    outgoing.end();
  });

  expect(answer.status).toBe(status);
  expect(answer.headers).toMatchObject({ 'cache-control': expect.stringMatching(/\bno-store\b/) as string, 'x-content-type-options': 'nosniff' });
});
