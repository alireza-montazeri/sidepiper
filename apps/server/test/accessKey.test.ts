import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorAnswerSchema, HealthSchema, PROTOCOL_VERSION } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { captureOutput } from './support/captureOutput';
import { bearer, send } from './support/send';
import { startTestServer, temporaryFolder } from './support/testServer';

test('the key in the key file opens the server', async () => {
  const server = await startTestServer();

  const answer = await send(server.url, '/v1/health', { headers: bearer(server.key) });

  expect(answer.status).toBe(200);
  expect(HealthSchema.parse(JSON.parse(answer.body))).toMatchObject({ name: 'sidepiper', protocol: PROTOCOL_VERSION });
});

test('without the right key, every /v1 address gives the same refusal', async () => {
  const server = await startTestServer();
  const badHeaders = {
    'no key': {},
    'an empty key': { Authorization: 'Bearer ' },
    'another key': bearer('A'.repeat(43)),
    'the key with one more letter': bearer(`${server.key}A`),
    'the key without "Bearer"': { Authorization: server.key },
  };
  const addresses = [
    ['GET', '/v1/health'],
    ['GET', '/v1/events?project=project-one'],
    ['GET', '/v1/events'],
    ['GET', '/v1/no-such-address'],
    ['POST', '/v1/health'],
    ['GET', '/v1'],
  ] as const;

  const refusals = new Set<string>();
  for (const [method, path] of addresses) {
    for (const [description, headers] of Object.entries(badHeaders)) {
      const answer = await send(server.url, path, { method, headers });
      expect(answer.status, `${method} ${path} with ${description}`).toBe(401);
      refusals.add(answer.body);
    }
  }

  expect(refusals.size).toBe(1);
  expect(ErrorAnswerSchema.parse(JSON.parse([...refusals].join())).error).toContain('access key');
});

test('a restart keeps the same key', async () => {
  const dataDir = await temporaryFolder();
  const before = await startTestServer({ dataDir });
  await before.close();

  const after = await startTestServer({ dataDir });

  expect((await send(after.url, '/v1/health', { headers: bearer(before.key) })).status).toBe(200);
});

test('nothing the server prints contains the key', async () => {
  const printed = captureOutput();
  const server = await startTestServer();
  const requests = [
    ['GET', '/v1/health', bearer(server.key)],
    ['GET', '/v1/no-such-address', bearer(server.key)],
    ['GET', `/v1/${server.key}?key=${server.key}`, {}],
    ['POST', '/v1/health', { Authorization: server.key }],
    ['GET', '//', bearer(server.key)],
  ] as const;

  const statuses: unknown[] = [];
  for (const [method, path, headers] of requests) statuses.push((await send(server.url, path, { method, headers })).status);

  expect(statuses).toEqual([200, 404, 401, 401, 400]);
  expect(printed()).not.toContain(server.key);
});

test('a fault in the server is printed without the key', async () => {
  const printed = captureOutput();
  // No program can have this name, so trying to start it is a fault that nothing expects.
  const server = await startTestServer({ claude: { command: 'claude\0', args: [] } });

  const answer = await send(server.url, '/v1/health', { headers: bearer(server.key) });

  expect(answer.status).toBe(500);
  expect(ErrorAnswerSchema.parse(JSON.parse(answer.body)).error).toContain('Try again');
  expect(printed()).toContain('null bytes');
  expect(printed()).not.toContain(server.key);
});

test.each([
  ['cut short', `${'k'.repeat(40)}\n`],
  ['empty', ''],
  ['something else', 'Not a key, but long enough to look like one.\n'],
])('a key file that is %s stops the server and is not replaced', async (_description, contents) => {
  const dataDir = await temporaryFolder();
  const file = join(dataDir, 'access-key');
  await writeFile(file, contents);

  await expect(startTestServer({ dataDir })).rejects.toThrow(/access key.*damaged.*delete/is);

  expect(await readFile(file, 'utf8')).toBe(contents);
});

test('a key file that cannot be read stops the server with what to check', async () => {
  const dataDir = await temporaryFolder();
  await mkdir(join(dataDir, 'access-key'));

  await expect(startTestServer({ dataDir })).rejects.toThrow(/couldn't open the access key.*check/is);
});

// Windows ignores these permissions. The key file gets the ones of its folder there.
const testWithPermissions = test.skipIf(process.platform === 'win32');

testWithPermissions('only the owner can read a new key file', async () => {
  const dataDir = await temporaryFolder();

  await startTestServer({ dataDir });

  expect((await stat(join(dataDir, 'access-key'))).mode & 0o777).toBe(0o600);
});

testWithPermissions('a key file that others could read is closed to them', async () => {
  const dataDir = await temporaryFolder();
  const before = await startTestServer({ dataDir });
  await before.close();
  await chmod(join(dataDir, 'access-key'), 0o644);

  await startTestServer({ dataDir });

  expect((await stat(join(dataDir, 'access-key'))).mode & 0o777).toBe(0o600);
});

// Windows ignores these permissions, as DESIGN section 5 says, so there is nothing to close there.
const onLinux = test.runIf(process.platform === 'linux');

onLinux('on Linux, a data folder of SidePiper\'s own that others could open is closed to them, and the log says so without the key', async () => {
  const dataDir = await temporaryFolder();
  const before = await startTestServer({ dataDir });
  await before.close();
  await chmod(dataDir, 0o755);
  await chmod(join(dataDir, 'sessions'), 0o777);
  const printed = captureOutput();

  const server = await startTestServer({ dataDir });

  expect((await stat(dataDir)).mode & 0o777).toBe(0o700);
  expect((await stat(join(dataDir, 'sessions'))).mode & 0o777).toBe(0o700);
  expect(printed()).toContain(`${dataDir} could be opened by other users of this computer, so SidePiper closed it to them (755 is now 700)`);
  expect(printed()).toContain(`${join(dataDir, 'sessions')} could be opened`);
  expect(printed()).not.toContain(server.key);
});

onLinux('on Linux, a data folder that holds files of others is left as it is, and the log says what to do', async () => {
  const dataDir = await temporaryFolder();
  await writeFile(join(dataDir, 'notes.txt'), 'Not SidePiper’s');
  await chmod(dataDir, 0o755);
  const printed = captureOutput();

  await startTestServer({ dataDir });

  expect((await stat(dataDir)).mode & 0o777).toBe(0o755);
  expect(printed()).toContain(`${dataDir} can be opened by other users of this computer`);
  expect(printed()).toMatch(/not only SidePiper's.*chmod 700 .*--data/s);
});
