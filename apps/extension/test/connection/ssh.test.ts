import { expect, test, vi } from 'vitest';
import * as z from 'zod';
import { createFakeSsh, serverBehind, type SshScenario } from '../../../../test/fake-ssh/createFakeSsh';
import { controlClock, until } from '../../../../test/support/clock';
import { startTestServer } from '../../../server/test/support/testServer';
import { connectTo, prepareConnection, SOME_KEY } from './support/connectTo';
import { sayHello, startOddServer, withEvents } from './support/oddServer';

const ADDRESS = 'alex@my-server.example';
const HEALTH = { method: 'GET', path: '/v1/health', answer: z.object({ name: z.string() }) } as const;

/** A SidePiper server that takes any key, and an `ssh` that leads there. */
async function behindSsh(change: Partial<SshScenario> = {}) {
  const server = await startOddServer(withEvents(sayHello));
  const scenario = { ...serverBehind({ url: server.url, key: SOME_KEY }), ...change };
  return { server, scenario, ssh: await createFakeSsh(scenario) };
}

test('with SSH the address is enough: the access key comes from the server itself', async () => {
  const server = await startTestServer();
  const ssh = await createFakeSsh(serverBehind(server));

  const { connection, reached } = connectTo({ address: ADDRESS, key: null, ssh: ssh.program });

  await reached('connected');
  await expect(connection.request(HEALTH)).resolves.toMatchObject({ name: 'sidepiper' });
});

test('ssh never asks, opens one way to the server and nothing else, and gets the address after every option', async () => {
  const { ssh } = await behindSsh();

  await connectTo({ address: 'alex@my-server.example:2222', key: null, ssh: ssh.program }).reached('connected');

  const args = (await ssh.calls())[0]?.args ?? [];
  const options = args.flatMap((arg, index) => (arg === '-o' ? [args[index + 1]] : []));
  expect(options).toEqual(
    expect.arrayContaining([
      'BatchMode=yes',
      'ExitOnForwardFailure=yes',
      'ForwardAgent=no',
      'ForwardX11=no',
      'PermitLocalCommand=no',
      'ControlMaster=no',
      'ControlPath=none',
      'RemoteCommand=none',
    ]),
  );
  expect(options.join(), 'who the server is stays for the user to say').not.toMatch(/StrictHostKeyChecking|KnownHosts/i);
  expect(args.filter((arg) => /^-[LRDW]/.test(arg))).toEqual(['-L']);
  expect(args[args.indexOf('-L') + 1]).toMatch(/^127\.0\.0\.1:\d+:127\.0\.0\.1:8765$/);
  expect(args.slice(args.indexOf('-p'), -1)).toEqual(['-p', '2222', '--', 'alex@my-server.example']);
  expect(args.at(-1), 'the command only reads').toMatch(/^(echo[^;&|<>$`]*|cat [^;&|<>$`]+|exec cat)(; (echo[^;&|<>$`]*|cat [^;&|<>$`]+|exec cat))*$/);
});

test('a port of its own on the server is found by itself', async () => {
  const server = await startOddServer(withEvents(sayHello));
  const ssh = await createFakeSsh(serverBehind({ url: server.url, key: SOME_KEY }, '9000'));

  await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).reached('connected');

  expect(await ssh.calls()).toHaveLength(2);
});

test.each([
  ['what the shell on the server prints first doesn\'t matter', { greeting: 'Welcome!\nPORT=1\nsidepiper' }, 1],
  ['a port that is taken on this computer is exchanged for another', { takenPorts: 2 }, 3],
])('%s', async (_name, change, starts) => {
  const { ssh } = await behindSsh(change);

  await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).reached('connected');

  expect(await ssh.calls()).toHaveLength(starts);
});

test('a server without settings, started by hand, is looked for at the usual port', async () => {
  const { scenario, ssh } = await behindSsh();
  await ssh.imitate({ ...scenario, files: { '.sidepiper/access-key': SOME_KEY } });

  await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).reached('connected');
});

test.each<[string, string, RegExp, RegExp, 'address' | null]>([
  ['the name is wrong', 'ssh: Could not resolve hostname my-server.example: No such host is known. ', /couldn't find/, /spelling/, 'address'],
  ['nothing listens for SSH', 'ssh: connect to host my-server.example port 22: Connection refused', /doesn't accept SSH/, /port/, 'address'],
  ['the server is off', 'ssh: connect to host my-server.example port 22: Connection timed out', /didn't answer/, /switched off/, 'address'],
  ['the network is gone', 'ssh: connect to host my-server.example port 22: Network is unreachable', /didn't answer/, /switched off/, 'address'],
  ['the server hangs up', 'kex_exchange_identification: Connection closed by remote host\r\nConnection closed by 198.51.100.7 port 22', /didn't answer/, /switched off/, 'address'],
  ['this computer never met the server', 'Host key verification failed.', /hasn't connected to .* before/, /ssh alex@my-server\.example.* once/, 'address'],
  [
    'the server is another one than before',
    '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\nHost key for my-server.example has changed and you have requested strict checking.\r\nHost key verification failed.',
    /isn't the same server/,
    /installed again/,
    'address',
  ],
  ['no key fits', 'alex@my-server.example: Permission denied (publickey,password).', /didn't accept your SSH sign-in/, /without typing a password/, 'address'],
  ['too many keys were tried', 'Received disconnect from 198.51.100.7 port 22:2: Too many authentication failures', /didn't accept your SSH sign-in/, /without typing a password/, 'address'],
  ['something nobody thought of', 'C:\\\\Users\\\\alex/.ssh/config: line 3: Bad configuration option: hots', /SSH couldn't connect/, /Open a terminal/, 'address'],
])('when %s, the user is told in plain words', async (_name, complaint, summary, nextStep, field) => {
  const { ssh } = await behindSsh({ complaint });

  const problem = await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).failure();

  expect(problem.summary).toMatch(summary);
  expect(problem.nextStep).toMatch(nextStep);
  expect(problem.field).toBe(field);
  expect(JSON.stringify(problem), "nothing of ssh's own words, which name files and keys").not.toMatch(/hots|198\.51|publickey/);
});

test.each([
  ['every port it tries on this computer is taken', { takenPorts: 99 }, 6],
  ['the server prints without end', { greeting: 'x'.repeat(200_000) }, 1],
])('when %s, SidePiper gives up instead of going on for ever', async (_name, change, starts) => {
  const { ssh } = await behindSsh(change);

  const problem = await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).failure();

  expect(problem.kind).toBe('sshFailed');
  expect(await ssh.calls()).toHaveLength(starts);
});

test('a refused sign-in without a name in the address says to add one', async () => {
  const { ssh } = await behindSsh({ complaint: 'alex@my-server.example: Permission denied (publickey).' });

  const problem = await connectTo({ address: 'my-server.example', key: null, ssh: ssh.program }).failure();

  expect(problem.nextStep).toMatch(/alex@my-server\.example/);
});

test('a computer without ssh says what to install', async () => {
  const problem = await connectTo({ address: ADDRESS, key: null, ssh: { command: '/no/such/ssh', args: [] } }).failure();

  expect(problem.summary).toMatch(/no SSH program/);
  expect(problem.nextStep).toMatch(/OpenSSH Client/);
});

test('an ssh that is there but can\'t be started says to try it in a terminal', async () => {
  const notAProgram = import.meta.filename;

  const problem = await connectTo({ address: ADDRESS, key: null, ssh: { command: notAProgram, args: [] } }).failure();

  expect(problem.kind).toBe('sshFailed');
});

test('an account without SidePiper is told apart from a SidePiper that is stopped', async () => {
  const { scenario, ssh } = await behindSsh();
  await ssh.imitate({ ...scenario, files: {} });
  const missing = await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).failure();
  await ssh.imitate({ ...scenario, ports: {} });
  const stopped = await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).failure();

  expect(missing.summary).toMatch(/isn't set up in this account/);
  expect(stopped.summary).toBe(`SidePiper isn't running on ${ADDRESS}.`);
  expect(stopped.nextStep).toMatch(/sidepiper restart/);
});

test('a server that forbids forwarding names the setting', async () => {
  const { ssh } = await behindSsh({ forbidsForwarding: true });

  const problem = await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).failure();

  expect(problem.nextStep).toMatch(/AllowTcpForwarding/);
  expect(problem.actor).toBe('owner');
});

test('a server that refuses the key of this account points at the account', async () => {
  const server = await startTestServer();
  const ssh = await createFakeSsh(serverBehind({ url: server.url, key: SOME_KEY }));

  const problem = await connectTo({ address: ADDRESS, key: null, ssh: ssh.program }).failure();

  expect(problem.summary).toMatch(/another account/);
  expect(problem.field).toBe('address');
});

test('an ssh that never gets through is given up after 30 seconds, and ended', async () => {
  controlClock();
  const { ssh } = await behindSsh({ hangsFrom: 1 });
  const { states, failure } = connectTo({ address: ADDRESS, key: null, ssh: ssh.program });
  await until(async () => (await ssh.calls()).length === 1);

  await vi.advanceTimersByTimeAsync(29_999);
  expect(states).toEqual([{ status: 'connecting' }]);
  await vi.advanceTimersByTimeAsync(1);

  expect((await failure()).summary).toMatch(/didn't answer/);
  await until(async () => !(await ssh.isRunning()));
});

test('each start of ssh has the 30 seconds for itself, so that a slow server with a port of its own is reached', async () => {
  controlClock();
  const server = await startOddServer(withEvents(sayHello));
  const scenario = serverBehind({ url: server.url, key: SOME_KEY }, '9000');
  const ssh = await createFakeSsh({ ...scenario, hangsFrom: 1 });
  const { reached } = connectTo({ address: ADDRESS, key: null, ssh: ssh.program });
  await until(async () => (await ssh.calls()).length === 1);
  await vi.advanceTimersByTimeAsync(29_000);
  await ssh.imitate({ ...scenario, hangsFrom: 2 });
  await until(async () => (await ssh.calls()).length === 2);
  await vi.advanceTimersByTimeAsync(29_000);

  await ssh.imitate(scenario);

  await reached('connected');
});

test('a request that is on its way when ssh ends says that SidePiper connects again by itself', async () => {
  const { ssh } = await behindSsh();
  const { connection, reached } = connectTo({ address: ADDRESS, key: null, ssh: ssh.program });
  await reached('connected');

  await ssh.cut();

  await expect(connection.request(HEALTH)).rejects.toMatchObject({ problem: { kind: 'connectionLost' } });
});

test('when ssh ends, SidePiper connects again by itself, and a request meanwhile says so instead of going nowhere', async () => {
  const { ssh, server } = await behindSsh();
  const { connection, states, reached } = connectTo({ address: ADDRESS, key: null, ssh: ssh.program });
  await reached('connected');

  await ssh.cut();

  await reached('reconnecting');
  const before = server.requests.length;
  await expect(connection.request(HEALTH)).rejects.toMatchObject({ problem: { kind: 'connectionLost' } });
  expect(server.requests).toHaveLength(before);
  await reached('connected');
  expect(states.map(({ status }) => status)).toEqual(['connecting', 'connected', 'reconnecting', 'connected']);
  expect(await ssh.calls()).toHaveLength(2);
});

test('closing the connection ends ssh', async () => {
  const { ssh } = await behindSsh();
  const { connection, reached } = connectTo({ address: ADDRESS, key: null, ssh: ssh.program });
  await reached('connected');

  connection.close();

  await until(async () => !(await ssh.isRunning()));
});

test('nothing is started for an address that was only typed', async () => {
  const { ssh } = await behindSsh();

  prepareConnection({ address: ADDRESS, key: null, ssh: ssh.program });

  expect(await ssh.calls()).toEqual([]);
});
