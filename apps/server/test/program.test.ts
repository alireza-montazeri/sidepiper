import { existsSync } from 'node:fs';
import { chmod, link, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, test } from 'vitest';
import { createFakeClaude, type FakeClaude } from '../../../test/fake-claude/createFakeClaude';
import { Client } from './support/client';
import { openStream } from './support/openStream';
import { bearer, send } from './support/send';
import { ServerProgram } from './support/serverProgram';
import { runningClaudes } from './support/startChat';
import { keyIn, temporaryFolder } from './support/testServer';

/** The service file tells systemd not to start the server again after this one. */
const OWNER_MUST_FIX = 78;

let program: ServerProgram;

beforeAll(async () => {
  program = await ServerProgram.build();
  return () => program.remove();
});

test('a damaged key ends the server with the code that says "don\'t start me again"', async () => {
  const dataDir = await temporaryFolder();
  await writeFile(join(dataDir, 'access-key'), 'damaged');

  const ending = await program.run('--data', dataDir);

  expect(ending).toMatchObject({ code: OWNER_MUST_FIX, printed: '' });
  expect(ending.problems).toMatch(/access key.*damaged/s);
});

// Windows ends a program without asking it, and can't start a script as if it were a program.
test.skipIf(process.platform === 'win32')('asked to stop while Claude works, the server ends well and leaves no Claude behind', async () => {
  const dataDir = await temporaryFolder();
  const claude = await createFakeClaude(await temporaryFolder(), { signIn: 'subscription', reply: [{ write: 'One ' }, 'hold'] });
  const server = await program.start('--data', dataDir, '--claude', await asOneProgram(claude));
  const client = await Client.connect({ url: server.url, key: await keyIn(dataDir) });
  await client.say(await client.start(), 'Count');
  await claude.holding();

  const ending = await server.stop();

  expect(ending).toMatchObject({ code: 0, problems: '' });
  expect(await runningClaudes(claude)).toBe(0);
});

test('after a new key and a restart, only the new key opens the server', async () => {
  const dataDir = await temporaryFolder();
  const before = await program.start('--data', dataDir);
  const oldKey = await keyIn(dataDir);
  const stream = await openStream({ url: before.url, key: oldKey }, 'project-one');
  await stream.next();

  const change = await program.run('--new-key', '--data', dataDir);
  await before.stop();
  const { url } = await program.start('--data', dataDir);

  expect(change).toEqual({ code: 0, printed: expect.stringMatching(/^[\w-]{43}\n$/) as string, problems: '' });
  await expect(stream.next()).rejects.toThrow();
  for (const path of ['/v1/health', '/v1/events?project=project-one']) {
    expect((await send(url, path, { headers: bearer(oldKey) })).status, `${path} with the old key`).toBe(401);
  }
  const newKey = change.printed.trim();
  expect((await send(url, '/v1/health', { headers: bearer(newKey) })).status).toBe(200);
  expect((await openStream({ url, key: newKey }, 'project-one')).status).toBe(200);
});

/** The owner names one file, and the fake needs Node.js and a folder. */
async function asOneProgram({ program: { command, args } }: FakeClaude): Promise<string> {
  const file = join(await temporaryFolder(), 'claude');
  await writeFile(file, `#!/bin/sh\nexec ${[command, ...args].map((part) => `'${part}'`).join(' ')} "$@"\n`);
  await chmod(file, 0o755);
  return file;
}

test('a new key never goes into a file that was left beside the key file, and only the owner can read it', async () => {
  const dataDir = await temporaryFolder();
  const elsewhere = join(dataDir, 'elsewhere.txt');
  await writeFile(elsewhere, 'not a key');
  // A link shares its contents, so writing into the leftover file would write there too.
  await link(elsewhere, join(dataDir, 'access-key.new'));

  const change = await program.run('--new-key', '--data', dataDir);

  expect(change).toMatchObject({ code: 0, problems: '' });
  expect(await readFile(elsewhere, 'utf8')).toBe('not a key');
  expect(await keyIn(dataDir)).toBe(change.printed.trim());
  expect(existsSync(join(dataDir, 'access-key.new'))).toBe(false);
  if (process.platform !== 'win32') expect((await stat(join(dataDir, 'access-key'))).mode & 0o777).toBe(0o600);
});
