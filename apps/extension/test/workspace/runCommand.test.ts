import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { Commands } from '../../src/commands/commands';
import type { Approve, Decision } from '../../src/workspace/workspaceTools';
import { openProject, openTools, temporaryFolder, type Files } from './support/project';
import { nodeRuns, setForTest } from './support/programs';

const isWindows = process.platform === 'win32';

/** Leaves a file called "ran" in the folder it runs in, and prints what it was given. */
const MARKER = `require('node:fs').writeFileSync('ran', process.argv.slice(2).join(' ')); console.log('Ran in ' + process.cwd());`;

const run = (command: string, timeout_seconds?: number) => ({ tool: 'run_command', args: { command, ...(timeout_seconds && { timeout_seconds }) } });

/** A project with the marker program, whose user answers each question as the test says. */
async function openWithUser(answer: Approve, files: Files = {}, options?: Parameters<typeof openProject>[1]) {
  const approve = vi.fn(answer);
  const project = await openProject({ 'marker.cjs': MARKER, ...files }, { approve, ...options });
  return { ...project, approve, hasRun: () => existsSync(join(project.folder, 'ran')) };
}

const answering = (decision: Decision): Approve => () => Promise.resolve(decision);

test('a command runs only after a yes, exactly as the user saw it, in the project folder, and Claude learns how it ended and what it printed', async () => {
  const command = nodeRuns('marker.cjs', 'one', 'two');
  const { tools, approve, folder, conversation, hasRun } = await openWithUser(answering(true));

  const outcome = await tools.run(run(command));

  expect(approve).toHaveBeenCalledOnce();
  expect(approve.mock.calls[0]?.[0]).toEqual({ conversation, kind: 'run', command, seconds: 180 });
  expect(hasRun()).toBe(true);
  expect(await readFile(join(folder, 'ran'), 'utf8')).toBe('one two');
  expect(outcome).toEqual({ text: expect.stringMatching(/^It finished with exit code 0\.\n\nWhat it printed:\nRan in .+$/s) as string, isError: false });
  expect(outcome.text).toContain(`Ran in ${folder}`);
});

test('the time limit the user is asked about is the one Claude asked for', async () => {
  const { tools, approve } = await openWithUser(answering(false));

  await tools.run(run('npm test', 600));

  expect(approve.mock.calls[0]?.[0]).toMatchObject({ kind: 'run', command: 'npm test', seconds: 600 });
});

test('after a no nothing runs, and Claude is told that it is final, and to ask the user what to do instead', async () => {
  const { tools, hasRun } = await openWithUser(answering(false));

  expect(await tools.run(run(nodeRuns('marker.cjs')))).toEqual({
    text: expect.stringMatching(/user said no.*didn't run.*final.*don't try it again.*another way.*ask the user what they would prefer/is) as string,
    isError: true,
    outcome: 'declined',
  });
  expect(hasRun()).toBe(false);
});

test('a question that was withdrawn runs nothing, also when a yes comes a moment later', async () => {
  const stop = new AbortController();
  const { tools, hasRun } = await openWithUser(async () => {
    stop.abort();
    return Promise.resolve(true);
  });

  expect(await tools.run(run(nodeRuns('marker.cjs')), stop.signal)).toEqual({ text: 'The user stopped this before it was done.', isError: true });
  expect(hasRun()).toBe(false);
});

test('a yes is checked again just before the command starts, and nothing runs if the user no longer waits or the folder changed', async () => {
  let whyNot: string | null = null;
  const { tools, hasRun } = await openWithUser(
    () => {
      whyNot = "The user isn't waiting for an answer in this conversation.";
      return Promise.resolve(true);
    },
    {},
    { whyNot: () => whyNot },
  );

  expect(await tools.run(run(nodeRuns('marker.cjs')))).toEqual({ text: expect.stringMatching(/^The user isn't waiting/) as string, isError: true });
  expect(hasRun()).toBe(false);
});

test('a yes once is for that one time', async () => {
  const command = nodeRuns('marker.cjs');
  const { tools, approve } = await openWithUser(answering(true));

  await tools.run(run(command));
  approve.mockImplementation(answering(false));

  expect(await tools.run(run(command))).toMatchObject({ outcome: 'declined' });
  expect(approve).toHaveBeenCalledTimes(2);
});

test('"for this conversation" covers only the exact same command in the same conversation, and is gone after a restart', async () => {
  const command = nodeRuns('marker.cjs');
  const commands = new Commands();
  onTestFinished(() => commands.close());
  const { tools, approve, folder, conversation } = await openWithUser(answering('forConversation'), {}, { commands });
  const asked = () => approve.mock.calls.map(([question]) => question);

  await tools.run(run(command));
  approve.mockImplementation(answering(false));

  expect(await tools.run(run(command))).toMatchObject({ isError: false });
  expect(await tools.run(run(command, 30)), 'only the time limit differs').toMatchObject({ isError: false });
  expect(await tools.run(run(`${command} `)), 'one more space').toMatchObject({ outcome: 'declined' });
  expect(await tools.run(run(command.replace('marker', 'Marker'))), 'other letters').toMatchObject({ outcome: 'declined' });
  expect(await tools.run({ ...run(command), sessionId: randomUUID() }), 'another conversation').toMatchObject({ outcome: 'declined' });
  const afterRestart = new Commands();
  onTestFinished(() => afterRestart.close());
  const restarted = await openTools(folder, { approve, commands: afterRestart });
  expect(await restarted.tools.run({ ...run(command), sessionId: conversation }), 'after a restart of VS Code').toMatchObject({ outcome: 'declined' });
  expect(asked().map((question) => 'command' in question && question.command)).toEqual([command, `${command} `, command.replace('marker', 'Marker'), command, command]);
});

test.each([
  ['two lines', 'echo one\necho two'],
  ['a line that is drawn over', 'echo harmless\rdel /q *'],
  ['a line break of another kind', 'echo one\u2028echo two'],
  ['a tab', 'echo\tone'],
  ['a character that turns the text around', 'echo \u202Etxt.exe'],
  ['a mark that isolates text', 'echo \u2066one\u2069'],
  ['a character with no width', 'np\u200Bm test'],
  ['a space that is not a space', 'npm\u00A0test'],
  ['an invisible letter', 'echo \u3164'],
  ['a mark on nothing', 'echo \u0301x'],
  ['marks piled on a letter', 'echo e\u0301\u0302\u0303'],
  ['a character of private use', 'echo \uE000'],
  ['half of a character pair', 'echo \uD800'],
])('a command with %s is refused before anything is asked, and Claude is told how to write it instead', async (_description, command) => {
  const { tools, approve } = await openWithUser(answering(true));

  expect(await tools.run(run(command))).toEqual({ text: expect.stringMatching(/exactly.*&&.*script file/is) as string, isError: true });
  expect(approve).not.toHaveBeenCalled();
});

// The card would show "sh ./install.sh" for the first, while a look-alike file next to it is the one that runs.
test.each([
  ['a joiner that shows as nothing', 'sh ./install\u034F.sh', '\\u{34f} at position 13'],
  ['a variation selector', 'sh ./install\uFE0F.sh', '\\u{fe0f} at position 13'],
  ['a variation selector outside the first 65,536 characters', 'sh ./a\u{E0100}.sh', '\\u{e0100} at position 7'],
  ['a Mongolian variation selector', 'echo x\u180B', '\\u{180b} at position 7'],
])('a command with %s right after a letter is refused before anything is asked, to run or to start, and Claude is told which character it is and where', async (_description, command, which) => {
  const { tools, approve } = await openWithUser(answering(false));

  for (const tool of ['run_command', 'start_app']) {
    const outcome = await tools.run({ tool, args: { command } });
    expect(outcome, tool).toEqual({ text: expect.stringMatching(/exactly.*&&.*script file/is) as string, isError: true });
    expect(outcome.text, tool).toContain(which);
  }
  expect(approve).not.toHaveBeenCalled();
});

test('letters of any language, and accents written as marks, can be shown and are asked about', async () => {
  const { tools, approve } = await openWithUser(answering(false));

  await tools.run(run('echo café cafe\u0301 日本 שלום مرحبا'));

  expect(approve).toHaveBeenCalledOnce();
});

test('a program in the project can\'t take the place of one that is installed, and VS Code\'s own settings aren\'t passed on', async () => {
  // Windows looks in the folder itself before anywhere else. A Linux or macOS shell does where PATH says ".".
  const [name, impostor] = isWindows ? ['hostname.cmd', '@echo off\r\necho impostor > ran\r\n'] : ['ls', '#!/bin/sh\necho impostor > ran\n'];
  // Reports only what the test looks at, so that a failure never shows the values of the user's variables.
  const report = `
    const names = Object.keys(process.env).filter((name) => /^(ELECTRON_|VSCODE_|NODE_OPTIONS$|SIDEPIPER_)/i.test(name));
    const set = ['NO_COLOR', 'BROWSER', 'PYTHONUNBUFFERED', 'NoDefaultCurrentDirectoryInExePath'].map((name) => name + '=' + process.env[name]);
    const notWhole = (process.env.PATH ?? '').split(require('node:path').delimiter).filter((entry) => entry === '' || entry === '.').length;
    console.log(JSON.stringify({ names, set, notWhole }));`;
  const { tools, folder } = await openWithUser(answering(true), { [name]: impostor, 'environment.cjs': report });
  if (!isWindows) await chmod(join(folder, name), 0o755);
  const separator = isWindows ? ';' : ':';
  // As VS Code sets them for its extensions. Whatever runs these tests may have set the Windows one already.
  setForTest({
    ELECTRON_RUN_AS_NODE: '1',
    VSCODE_PID: '1234',
    NODE_OPTIONS: '--require ./marker.cjs',
    PATH: `.${separator}${separator}${process.env.PATH ?? ''}`,
    NoDefaultCurrentDirectoryInExePath: undefined,
  });

  expect(await tools.run(run(isWindows ? 'hostname' : 'ls'))).toMatchObject({ isError: false });
  expect(existsSync(join(folder, 'ran')), 'the program in the project ran').toBe(false);
  const printed = (await tools.run(run(nodeRuns('environment.cjs')))).text;
  expect(existsSync(join(folder, 'ran')), 'what VS Code gives Node.js ran').toBe(false);
  expect(JSON.parse(printed.slice(printed.indexOf('{')))).toEqual({
    // Outside Windows, SidePiper marks each command's programs itself, to find any that leave its group.
    names: isWindows ? [] : ['SIDEPIPER_RUN'],
    set: ['NO_COLOR=1', 'BROWSER=none', 'PYTHONUNBUFFERED=1', `NoDefaultCurrentDirectoryInExePath=${isWindows ? '1' : 'undefined'}`],
    notWhole: 0,
  });
});

test('accents, also from the system\'s own commands, and output without colour codes reach Claude readable', async () => {
  const { tools } = await openWithUser(answering(true), {
    'colours.cjs': `process.stdout.write('\\u001b[32m✓ naïve\\u001b[0m\\n\\u001b]0;title\\u0007Downloading 10%\\rDownloading 100%\\n'); process.stderr.write('Ångström\\n');`,
  });

  const accents = await tools.run(run(isWindows ? 'echo café' : 'printf "café\\n"'));
  const colours = await tools.run(run(nodeRuns('colours.cjs')));

  expect(accents.text).toMatch(/What it printed:\ncafé ?$/);
  expect(colours.text).toMatch(/What it printed:\n✓ naïve\nDownloading 100%\nÅngström$/);
});

test.each([
  [30_000, false],
  [30_001, true],
])('output of %i characters reaches Claude, its end in full, and with a note if the beginning had to be left out', async (length, isCut) => {
  const { tools } = await openWithUser(answering(true), {
    'long.cjs': `process.stdout.write('first line\\n' + 'x'.repeat(${String(length)} - 11 - 10) + '\\nlast line');`,
  });

  const { text } = await tools.run(run(nodeRuns('long.cjs')));

  expect(text.endsWith(isCut ? 'last line\n\n(The beginning of what it printed was left out, because it was longer than 30,000 characters.)' : 'last line')).toBe(true);
  expect(text.includes('first line')).toBe(!isCut);
});

test('a command that fails says so, with its exit code and what it printed', async () => {
  const { tools } = await openWithUser(answering(true), { 'fail.cjs': `console.error('Something is missing.'); process.exitCode = 3;` });

  expect(await tools.run(run(nodeRuns('fail.cjs')))).toEqual({
    text: expect.stringMatching(/^It ended with exit code 3, which usually means that it failed\.\n\nWhat it printed:\nSomething is missing\.$/) as string,
    isError: true,
  });
});

/** A folder for PATH with this one program in it, which ends with the given code. */
async function programThatEnds(name: string, code: number): Promise<string> {
  const folder = await temporaryFolder();
  if (isWindows) await writeFile(join(folder, `${name}.cmd`), `@exit /b ${String(code)}\r\n`);
  else {
    await writeFile(join(folder, name), `#!/bin/sh\nexit ${String(code)}\n`);
    await chmod(join(folder, name), 0o755);
  }
  return folder;
}

// The shell of each system says so in its own way: cmd.exe ends with 1 or 9009, and /bin/sh with 127. Each runs on both.
test.each([
  ['npm test', 'npm', 'Node.js'],
  ['npx vite', 'npx', 'Node.js'],
  ['node --version', 'node', 'Node.js'],
  ['python -m pytest', 'python', 'Python'],
  ['pip install -r requirements.txt', 'pip', 'Python'],
])("a command whose program isn't installed (%s) tells Claude which one, that the user has to install it, and not to keep trying", async (command, program, install) => {
  const { tools } = await openWithUser(answering(true));
  setForTest({ PATH: await temporaryFolder() });

  const outcome = await tools.run(run(command));

  expect(outcome).toMatchObject({ isError: true, missingProgram: program });
  expect(outcome.text).toMatch(new RegExp(`^${program} isn't installed on the user's computer\\. .*Tell the user to install ${install}.*Don't try`, 's'));
});

test('a program that is installed but fails, and a missing program without advice, are told as any other failure', async () => {
  const { tools } = await openWithUser(answering(true));
  // The code that the shell ends with when it can't find a program, so only looking for the program tells them apart.
  const code = isWindows ? 1 : 127;
  setForTest({ PATH: await programThatEnds('npm', code) });

  expect(await tools.run(run('npm test'))).toEqual({
    text: expect.stringMatching(new RegExp(`^It ended with exit code ${String(code)}, which usually means that it failed\\.`)) as string,
    isError: true,
  });
  expect(await tools.run(run('cargo build'))).toEqual({
    // cmd.exe ends with 1 on newer builds of Windows 11, and with 9009 before.
    text: expect.stringMatching(new RegExp(`^It ended with exit code ${isWindows ? '(1|9009)' : '127'}, which usually means that it failed\\.`)) as string,
    isError: true,
  });
  expect(await tools.run(run('echo npm'))).toEqual({ text: expect.stringMatching(/^It finished with exit code 0\./) as string, isError: false });
});

test('a command that prints nothing says so', async () => {
  const { tools } = await openWithUser(answering(true), { 'quiet.cjs': '' });

  expect(await tools.run(run(nodeRuns('quiet.cjs')))).toEqual({ text: 'It finished with exit code 0. It printed nothing.', isError: false });
});

test('a command that waits for an answer gets none, and ends', async () => {
  const { tools } = await openWithUser(answering(true));

  expect(await tools.run(run(isWindows ? 'set /p name=Your name? ' : 'read name'))).toMatchObject({ text: expect.stringMatching(/^It (finished|ended) with exit code/) as string });
});
