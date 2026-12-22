import { randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { until } from '../../../../test/support/clock';
import { memoryInUse } from '../../../../test/support/memory';
import { Commands } from '../../src/commands/commands';
import type { Approve } from '../../src/workspace/workspaceTools';
import { openProject } from './support/project';
import { addProgram, addPrograms, nodeRuns, startedIn, stillRunning } from './support/programs';

/**
 * A small web server. It listens on the ports it is given, 0 for any free one, on 127.0.0.1 unless it is told "::1",
 * and writes "port-<port>" for each. With "print" it prints the address of the highest, which SidePiper wouldn't take
 * by itself.
 */
const SERVER = `
  const { createServer } = require('node:http');
  const { existsSync, writeFileSync } = require('node:fs');
  const args = process.argv.slice(2);
  const host = args.includes('::1') ? '::1' : '127.0.0.1';
  const ports = args.filter((arg) => /^\\d+$/.test(arg)).map(Number);
  const listen = async () => {
    const opened = [];
    for (const port of ports.length > 0 ? ports : [0]) {
      const server = createServer((request, response) => response.end('hello'));
      await new Promise((resolve) => server.listen(port, host, resolve));
      opened.push(server.address().port);
      writeFileSync('port-' + server.address().port, '');
    }
    if (args.includes('print')) console.log('Ready at http://localhost:' + Math.max(...opened) + '/app/');
    if (args.includes('lie')) console.log('Ready at http://127.0.0.1:9/elsewhere/');
  };
  writeFileSync('pid-' + process.pid, '');
  console.log('Starting');
  if (args.includes('late')) {
    const check = setInterval(() => { if (existsSync('go')) { clearInterval(check); void listen(); } }, 20);
  } else void listen();`;

const start = (command: string) => ({ tool: 'start_app', args: { command } });
const read = (app_id: string) => ({ tool: 'read_app_output', args: { app_id } });
const stop = (app_id: string) => ({ tool: 'stop_app', args: { app_id } });

async function openWithApps(approve: Approve = () => Promise.resolve(true)) {
  // Apps get far less time to show an address than the user's own, so that tests stay quick.
  const commands = new Commands({ addressWaitMs: 1_500 });
  const asked = vi.fn(approve);
  const project = await openProject({}, { approve: asked, commands });
  await addPrograms(project.folder);
  await addProgram(project.folder, 'server.cjs', SERVER);
  await addProgram(project.folder, 'fail.cjs', `console.error('Port 3000 is already in use.'); process.exitCode = 1;`);
  const ports = async () => (await readdir(project.folder)).filter((name) => name.startsWith('port-')).map((name) => Number(name.slice(5)));
  return { ...project, commands, approve: asked, ports };
}

test('an app that prints its address is asked about, keeps running after the answer, and Claude gets the address with its path', async () => {
  const { tools, approve, conversation, folder, ports } = await openWithApps();
  const command = nodeRuns('server.cjs', 'print');

  const outcome = await tools.run(start(command));

  expect(approve.mock.calls[0]?.[0]).toEqual({ conversation, kind: 'start', command });
  const [port] = await ports();
  expect(outcome).toEqual({
    text: expect.stringMatching(new RegExp(`^Started app-1\\. It listens at http://localhost:${String(port)}/app/ and keeps running.*stop_app.*check_url.*\\n\\nWhat it printed so far:\\nStarting\\nReady at`, 's')) as string,
    isError: false,
  });
  expect(await stillRunning(await startedIn(folder))).toHaveLength(1);
}, 20_000);

test('an app that prints nothing about its address gets it from the port its program opens', async () => {
  const { tools, ports } = await openWithApps();

  const { text } = await tools.run(start(nodeRuns('server.cjs')));

  expect(text).toContain(`It listens at http://localhost:${String((await ports())[0])}/ and keeps running`);
}, 20_000);

test('an address that the app prints but doesn\'t listen on is not taken', async () => {
  const { tools, ports } = await openWithApps();

  const { text } = await tools.run(start(nodeRuns('server.cjs', 'lie')));

  expect(text).toContain(`It listens at http://localhost:${String((await ports())[0])}/ and keeps running`);
}, 20_000);

test('an app that listens on the IPv6 address of this computer gets an address too', async () => {
  const { tools, ports } = await openWithApps();

  const { text } = await tools.run(start(nodeRuns('server.cjs', '::1')));

  expect(text).toContain(`It listens at http://localhost:${String((await ports())[0])}/`);
}, 20_000);

test('of two ports, the one the app printed is its address', async () => {
  const { tools, ports } = await openWithApps();

  const { text } = await tools.run(start(nodeRuns('server.cjs', '0', '0', 'print')));

  const opened = await ports();
  expect(opened).toHaveLength(2);
  expect(text).toContain(`It listens at http://localhost:${String(Math.max(...opened))}/app/ and`);
}, 20_000);

test('an app that is late to listen is reported as running without an address, and the address is picked up later', async () => {
  const { tools, folder, ports } = await openWithApps();

  expect(await tools.run(start(nodeRuns('server.cjs', 'late')))).toEqual({
    text: expect.stringMatching(/^Started app-1\. It runs, but hasn't opened a port yet.*read_app_output/s) as string,
    isError: false,
  });
  await writeFile(join(folder, 'go'), '');
  await until(async () => (await ports()).length === 1);

  await until(async () => (await tools.run(read('app-1'))).text.includes(`listens at http://localhost:${String((await ports())[0])}/`));
}, 20_000);

test('an app that fails at once says so, with what it printed, and nothing is left running', async () => {
  const { tools } = await openWithApps();

  expect(await tools.run(start(nodeRuns('fail.cjs')))).toEqual({
    text: expect.stringMatching(/^app-1 ended at once, with exit code 1, so it doesn't run\.\n\nWhat it printed:\nPort 3000 is already in use\.$/) as string,
    isError: true,
  });
  expect(await tools.run(read('app-1'))).toMatchObject({ text: expect.stringMatching(/^app-1 ended by itself, with exit code 1\./) as string });
}, 20_000);

test('stop_app answers once the app and everything it started have ended', async () => {
  const { tools, folder } = await openWithApps();
  await tools.run(start(nodeRuns('chain.cjs')));
  const started = await startedIn(folder);

  expect(await tools.run(stop('app-1'))).toEqual({ text: 'Stopped app-1, with everything it started.', isError: false });
  expect(started).toHaveLength(3);
  expect(await stillRunning(started)).toEqual([]);
  expect(await tools.run(read('app-1'))).toMatchObject({ text: expect.stringMatching(/^app-1 was stopped\./) as string });
  expect(await tools.run(stop('app-1'))).toEqual({ text: 'app-1 had already ended.', isError: false });
}, 20_000);

test('the user\'s Stop while an app is still starting ends it', async () => {
  const { tools, folder } = await openWithApps();
  const halt = new AbortController();

  const outcome = tools.run(start(nodeRuns('server.cjs', 'late')), halt.signal);
  await until(async () => (await startedIn(folder)).length === 1);
  halt.abort();

  expect(await outcome).toEqual({ text: 'The user stopped this before it was done.', isError: true });
  expect(await stillRunning(await startedIn(folder))).toEqual([]);
}, 20_000);

test('only the conversation that started an app can read or stop it, and another one starts its own after asking', async () => {
  const { tools, approve, conversation, folder } = await openWithApps();
  const other = randomUUID();
  const command = nodeRuns('wait.cjs');
  await tools.run(start(command));

  expect(await tools.run({ ...read('app-1'), sessionId: other })).toEqual({ text: expect.stringMatching(/^There is no app called "app-1" in this conversation\./) as string, isError: true });
  expect(await tools.run({ ...stop('app-1'), sessionId: other })).toEqual({ text: expect.stringMatching(/^There is no app called "app-1" in this conversation\./) as string, isError: true });
  expect(await stillRunning(await startedIn(folder))).toHaveLength(1);

  expect(await tools.run({ ...start(command), sessionId: conversation }), 'again in the same one').toMatchObject({ text: expect.stringMatching(/^app-1 already runs this command, so it wasn't started again\./) as string });
  expect(approve).toHaveBeenCalledOnce();
  expect(await tools.run({ ...start(command), sessionId: other })).toMatchObject({ text: expect.stringMatching(/^Started app-2\./) as string });
  expect(approve).toHaveBeenCalledTimes(2);
  expect(await stillRunning(await startedIn(folder))).toHaveLength(2);
}, 30_000);

test('at most five apps run at once in a window, and Claude is told how to make room', async () => {
  const { tools, approve, folder } = await openWithApps();
  for (const name of ['a', 'b', 'c', 'd', 'e']) await tools.run({ ...start(`${nodeRuns('wait.cjs')} ${name}`), sessionId: randomUUID() });

  expect(await tools.run(start(`${nodeRuns('wait.cjs')} f`))).toEqual({ text: expect.stringMatching(/already runs 5 apps.*stop_app.*ask the user/s) as string, isError: true });
  expect(approve).toHaveBeenCalledTimes(5);
  expect(await startedIn(folder)).toHaveLength(5);
}, 40_000);

test('a no starts nothing, and is final', async () => {
  const { tools, folder } = await openWithApps(() => Promise.resolve(false));

  expect(await tools.run(start(nodeRuns('wait.cjs')))).toMatchObject({ isError: true, outcome: 'declined' });
  expect(await startedIn(folder)).toEqual([]);
});

test('"for this conversation" for an app doesn\'t count for the same text as a command', async () => {
  const { tools, approve } = await openWithApps(() => Promise.resolve('forConversation'));
  const command = nodeRuns('separate.cjs');
  await tools.run(start(command));
  approve.mockImplementation(() => Promise.resolve(false));

  expect(await tools.run({ tool: 'run_command', args: { command } })).toMatchObject({ outcome: 'declined' });
}, 20_000);

test('an app that prints without end keeps only the end of it in memory, and Claude still gets its last part', async () => {
  const { tools, folder } = await openWithApps();
  // 100 MB, a block at a time, each once the one before is on its way, then a last line and a file that says it is out.
  await addProgram(folder, 'loud.cjs', `
    const block = ('x'.repeat(1023) + '\\n').repeat(1024);
    let left = 100;
    const next = () => {
      if (left-- > 0) process.stdout.write(block, next);
      else process.stdout.write('the last line\\n', () => require('node:fs').writeFileSync('printed', ''));
    };
    next();
    setInterval(() => {}, 1000);`);
  const before = await memoryInUse();

  expect(await tools.run(start(nodeRuns('loud.cjs')))).toMatchObject({ text: expect.stringMatching(/^Started app-1\./) as string });
  await until(async () => (await readdir(folder)).includes('printed'));
  await until(async () => (await tools.run(read('app-1'))).text.includes('the last line'));
  const used = (await memoryInUse()) - before;

  expect((await tools.run(read('app-1'))).text).toMatch(/x\nthe last line\n\n\(The beginning of what it printed was left out, because it was longer than 30,000 characters\.\)$/);
  expect(used, 'held for an app that still runs').toBeLessThan(20 * 1024 * 1024);
  await tools.run(stop('app-1'));
}, 60_000);
