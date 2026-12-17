import { join } from 'node:path';
import { HealthSchema, type Health } from '@sidepiper/protocol';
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

test('health names the server, its versions, the models and the state of Claude', async () => {
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription' });
  const server = await startTestServer({ claude: claude.program });

  expect(await health(server)).toEqual({
    name: 'sidepiper',
    version: extensionManifest.version,
    protocol: 1,
    models: ['sonnet', 'opus', 'haiku'],
    claude: { state: 'signedIn', version: '2.1.351', billing: 'subscription' },
  });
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
  expect(questions.sort()).toEqual(['--version', 'status']);

  await claude.imitate({ signIn: 'subscription' });
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await health(server)).claude).toMatchObject({ state: 'signedIn' });
});

test('a Claude that never answers holds health up for 10 seconds at most, and is not left running', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', fault: 'hangs' });
  const server = await startTestServer({ claude: claude.program });

  const answer = health(server);
  await until(async () => (await claude.calls()).length === 2);
  await vi.advanceTimersByTimeAsync(10_000);

  expect((await answer).claude).toEqual({ state: 'unknown', version: null });
  await until(() => hasEnded(claude));
});

test('stopping the server also ends a Claude that has not answered yet', async () => {
  controlClock();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', fault: 'hangs' });
  const server = await startTestServer({ claude: claude.program });
  const cutOff = expect(health(server)).rejects.toThrow();
  await until(async () => (await claude.calls()).length === 2);

  await server.close();

  await cutOff;
  await until(() => hasEnded(claude));
});

async function hasEnded(claude: FakeClaude): Promise<boolean> {
  return !(await claude.calls()).some(({ pid }) => isRunning(pid));
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
