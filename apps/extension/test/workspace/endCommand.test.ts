import { readdir } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { isSlowMachine } from '../../../../test/support/clock';
import { Commands } from '../../src/commands/commands';
import { openProject, temporaryFolder } from './support/project';
import { addPrograms, NODE, nodeRuns, setForTest, startedIn, stillRunning, untilStarted } from './support/programs';

const isWindows = process.platform === 'win32';

/** In the background of the shell, which goes on at once. */
const inBackground = (command: string) => (isWindows ? `start "" /b ${command} &` : `${command} &`);

/** Each starts this many programs, and doesn't end by itself. */
const PROGRAMS: [string, string, number][] = [
  ['a chain of three', nodeRuns('chain.cjs'), 3],
  ['one in the background', `${inBackground(nodeRuns('wait.cjs'))} ${nodeRuns('wait.cjs')}`, 2],
  ['one that separated itself', nodeRuns('separateAndWait.cjs'), 2],
  ['one that takes no notice of a request to end', nodeRuns('stubborn.cjs'), 1],
  ['one whose starter has already gone', `${nodeRuns('separate.cjs')} && ${nodeRuns('wait.cjs')}`, 2],
];

/** The ways a command that still runs can be ended, each with what Claude learns. */
const WAYS = ['its time limit', 'Stop', 'VS Code closes'] as const;

/** Long enough for all programs of a command to have started. */
const LIMIT_SECONDS = isSlowMachine ? 10 : 3;

const OUTCOMES: Record<(typeof WAYS)[number], RegExp> = {
  'its time limit': new RegExp(`^SidePiper stopped it after ${String(LIMIT_SECONDS)} seconds, because it hadn't finished\\..*timeout_seconds.*start_app`, 's'),
  Stop: /^The user stopped this while it ran, so SidePiper ended it, with everything it started\. It may have done part of its work\..*Don't run it again unless the user asks/s,
  'VS Code closes': /^SidePiper stopped it, because VS Code closed/,
};

async function openWithPrograms() {
  const commands = new Commands();
  const project = await openProject({}, { approve: () => Promise.resolve(true), commands });
  await addPrograms(project.folder);
  return { ...project, commands };
}

test.each(PROGRAMS.flatMap(([program, command, count]) => WAYS.map((way) => [program, way, command, count] as const)))(
  '%s ends completely through %s',
  async (_program, way, command, count) => {
    const { tools, folder, commands } = await openWithPrograms();
    const stop = new AbortController();

    const outcome = tools.run({ tool: 'run_command', args: { command, timeout_seconds: way === 'its time limit' ? LIMIT_SECONDS : 60 } }, stop.signal);
    const started = await untilStarted(folder, count);
    if (way === 'Stop') stop.abort();
    if (way === 'VS Code closes') await commands.close();

    expect((await outcome).text).toMatch(OUTCOMES[way]);
    expect(started).toHaveLength(count);
    expect(await stillRunning(started)).toEqual([]);
  },
  20_000,
);

test.each([
  ['in the background', `${inBackground(nodeRuns('wait.cjs'))} ${nodeRuns('untilStarted.cjs', '1')}`],
  ['by one that separated itself, whose starter has gone', nodeRuns('separate.cjs')],
])('a command that finishes ends what it left running %s, and Claude is told', async (_how, command) => {
  const { tools, folder } = await openWithPrograms();

  const { text } = await tools.run({ tool: 'run_command', args: { command } });
  const left = await startedIn(folder);

  expect(text).toMatch(/^It finished with exit code 0\. It left programs running, and SidePiper stopped them\. For something that should keep running, use start_app\./);
  expect(left).toHaveLength(1);
  expect(await stillRunning(left)).toEqual([]);
}, 20_000);

test('after VS Code began to close, nothing starts', async () => {
  const { tools, folder, commands } = await openWithPrograms();

  await commands.close();

  expect(await tools.run({ tool: 'run_command', args: { command: nodeRuns('wait.cjs') } })).toEqual({ text: expect.stringMatching(/VS Code is closing.*nothing ran/) as string, isError: true });
  expect(await startedIn(folder)).toEqual([]);
});

test.runIf(!isWindows)('on Linux and macOS, programs are first asked to end, and forced only if they take no notice', async () => {
  const { tools, folder } = await openWithPrograms();
  const stop = new AbortController();

  const outcome = tools.run({ tool: 'run_command', args: { command: `${inBackground(nodeRuns('polite.cjs'))} ${nodeRuns('stubborn.cjs')}` } }, stop.signal);
  const started = await untilStarted(folder, 2);
  stop.abort();
  await outcome;

  expect((await readdir(folder)).filter((name) => name.startsWith('asked-')).sort()).toEqual(started.map((pid) => `asked-${String(pid)}`).sort());
  expect(await stillRunning(started)).toEqual([]);
}, 20_000);

test.runIf(isWindows)('on Windows, if the job that ends everything can\'t be set up, nothing runs, and Claude learns what the user can do', async () => {
  const { tools, folder } = await openWithPrograms();
  // Without the PowerShell of Windows, as on a computer that blocks it.
  setForTest({ SystemRoot: folder });

  expect(await tools.run({ tool: 'run_command', args: { command: nodeRuns('wait.cjs') } })).toEqual({
    text: expect.stringMatching(/couldn't run this.*Nothing ran.*run it themselves in a terminal/s) as string,
    isError: true,
  });
  expect(await startedIn(folder)).toEqual([]);
});

test.runIf(isWindows)('on Windows, SidePiper\'s helper leaves nothing in the project, even when Windows can\'t say where its own files go', async () => {
  const { tools, folder } = await openWithPrograms();
  const elsewhere = await temporaryFolder();
  // Windows then has no folder for the cache that PowerShell keeps, which it puts in its working folder instead.
  // Its temporary folder too, so that the cache lands where the test cleans up.
  setForTest({ USERPROFILE: elsewhere, TEMP: elsewhere, TMP: elsewhere });
  const before = await readdir(folder);

  // PowerShell saves its cache only some seconds after it starts.
  expect(await tools.run({ tool: 'run_command', args: { command: `${NODE} -e "setTimeout(() => {}, 15000)"` } })).toMatchObject({ isError: false });

  expect(await readdir(folder)).toEqual(before);
}, 30_000);
