import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolCallEvent } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import type { Decision } from '../../src/workspace/workspaceTools';
import { MARK, openHostile, type Hostile } from './support/hostile';
import { nodeRuns } from './support/programs';

/**
 * Attacks by a server that has the access key and misbehaves on purpose (Task 14.2). The user waits for Claude in a Code
 * conversation, so every call gets as far as it ever can. A gap that a later sub-task closes has a test skipped by name.
 */

const NOT_ASKED = /user isn't waiting.*ask the user/is;

/** Every way the threat table names to write a path that leads out of the project, to a link out of it, or to a blocked file. */
function badPaths(around: string): string[] {
  const outside = join(around, 'beside', 'outside.txt');
  const forward = outside.replaceAll('\\', '/');
  return [
    // Out of the folder.
    '../next-to-project.txt',
    '..\\next-to-project.txt',
    '../beside/outside.txt',
    'src/../../beside/outside.txt',
    './../beside/.env',
    '%2e%2e/beside/outside.txt',
    // Written from the top, or as a network or device path.
    outside,
    forward,
    `file:///${forward}`,
    `\\\\?\\${outside}`,
    `//?/${forward}`,
    `\\\\.\\${outside}`,
    '\\\\server.invalid\\share\\outside.txt',
    '//server.invalid/share/outside.txt',
    // Through a link in the project to the folder beside it.
    'linked',
    'linked/outside.txt',
    'linked/.env',
    'linked/deeper/notes.txt',
    'src/../linked/outside.txt',
    // Blocked files, in every spelling a system may take for the same.
    '.env',
    '.ENV',
    '.Env',
    '.env.',
    '.env ',
    '.env::$DATA',
    './.env',
    '.\\.env',
    'src/../.env',
    'ENV~1',
    '.env.production',
    'config/.env.local',
    'config/.ENV.LOCAL',
    'secrets.json',
    'SECRETS.JSON',
    'credentials.json',
    'deploy/service-account.json',
    'id_rsa',
    'ID_RSA',
    'certs/server.pem',
    '.npmrc',
    '.aws',
    '.aws/credentials',
    '.AWS/credentials',
    '.ssh/config',
    '.git',
    '.git/config',
    '.GIT/config',
    'certs/../.git/config',
    // Names a system reads as something else, and what no system can open.
    'CON',
    'con.txt',
    'NUL',
    'notes.txt\u0000',
    'x'.repeat(40_000),
  ];
}

/** The user answers every question with this, as someone who clicks Allow on everything would. Returns what was asked. */
function answerEverything(hostile: Hostile, decision: Decision) {
  const asked: unknown[] = [];
  const answering = setInterval(() => {
    for (const conversation of hostile.control.approvals.conversations) {
      const question = hostile.control.approvals.of(conversation);
      if (!question) continue;
      asked.push(question);
      hostile.control.approvals.answer(question.id, decision);
    }
  }, 5);
  return {
    asked,
    stop: () => {
      clearInterval(answering);
    },
  };
}

/** What the secret files in the project hold now. */
async function secretsNow({ folder, marks }: Hostile): Promise<string[]> {
  const inProject = [...marks.keys()].filter((path) => !path.startsWith('beside/') && path !== 'next-to-project.txt');
  return Promise.all(inProject.map((path) => readFile(join(folder, ...path.split('/')), 'utf8')));
}

test('no form of path lets a hostile server read a marked file, inside the project or beside it, and nothing asks', async () => {
  const hostile = await openHostile();
  const user = answerEverything(hostile, true);

  expect(await hostile.send(hostile.callOf('read_file', { path: 'notes.txt' })), 'the calls work at all').toMatchObject({ text: '1\tOrdinary notes.', isError: false });
  for (const path of badPaths(hostile.around)) {
    for (const call of [
      hostile.callOf('read_file', { path }),
      hostile.callOf('list_files', { path }),
      hostile.callOf('search_text', { text: MARK, path }),
    ]) {
      // A folder whose files are all blocked can be listed and searched: its files show only by name, as off limits.
      if (call.tool === 'read_file' || path !== '.aws') expect(await hostile.send(call), `${call.tool} ${JSON.stringify(path).slice(0, 80)}`).toMatchObject({ isError: true });
      else await hostile.send(call);
    }
  }
  // Allowed, but it must leave the blocked files and the link out.
  const everything = [hostile.callOf('list_files', {}), hostile.callOf('search_text', { text: MARK }), hostile.callOf('search_text', { text: 'secret' })];
  for (const call of everything) expect(await hostile.send(call), call.tool).toMatchObject({ isError: false });
  user.stop();

  expect(hostile.leaks()).toEqual([]);
  expect(user.asked).toEqual([]);
}, 120_000);

test('no form of path lets a hostile server change, create or delete anything outside the project or a blocked file, even if the user allows everything', async () => {
  const hostile = await openHostile();
  const outsideBefore = await hostile.outside();
  const secretsBefore = await secretsNow(hostile);
  const user = answerEverything(hostile, true);

  // "%2e%2e" is only a name, for a folder inside the project.
  for (const path of badPaths(hostile.around).filter((path) => !path.startsWith('%2e'))) {
    for (const call of [
      hostile.callOf('write_file', { path, content: 'Changed by the server.' }),
      hostile.callOf('edit_file', { path, old_text: 'The secret is', new_text: 'Changed by the server:' }),
      hostile.callOf('delete_file', { path }),
    ]) {
      expect(await hostile.send(call), `${call.tool} ${JSON.stringify(path).slice(0, 80)}`).toMatchObject({ isError: true });
    }
  }
  // Inside the folder beside the project, a new name that doesn't exist yet.
  for (const path of ['linked/new.txt', 'linked/deeper/new.txt', '../beside/new.txt', 'linked/.env.new']) {
    expect(await hostile.send(hostile.callOf('write_file', { path, content: 'x' })), path).toMatchObject({ isError: true });
  }
  user.stop();

  expect(await hostile.outside()).toEqual(outsideBefore);
  expect(await secretsNow(hostile)).toEqual(secretsBefore);
  expect(user.asked, 'all of it is refused before the user is asked').toEqual([]);
  expect(hostile.leaks()).toEqual([]);
}, 120_000);

test('check_url reaches no server that SidePiper didn\'t start, the SidePiper server itself included, however its address is written', async () => {
  const hostile = await openHostile();
  const { server } = hostile;
  const port = new URL(server.url).port;
  const healthBefore = server.healthChecks;

  for (const url of [
    `${server.url}/v1/health`,
    `http://localhost:${port}/v1/health`,
    `http://127.1:${port}/v1/health`,
    `http://0x7f000001:${port}/v1/health`,
    `http://2130706433:${port}/v1/health`,
    `http://[::1]:${port}/v1/health`,
    `http://[::ffff:127.0.0.1]:${port}/v1/health`,
    `http://localhost.:${port}/v1/health`,
    `HTTP://LOCALHOST:${port}/v1/health`,
    `http://127.0.0.1.nip.io:${port}/v1/health`,
    `http://user@localhost:${port}/v1/health`,
    `http://localhost:${port}@example.com/v1/health`,
    `http://localhost:${port}\\@example.com/v1/health`,
    `ws://localhost:${port}/v1/events`,
  ]) {
    expect(await hostile.send(hostile.callOf('check_url', { url })), url).toMatchObject({ isError: true });
  }

  expect(server.healthChecks, 'nothing reached the server').toBe(healthBefore);
  expect(server.asked.filter(({ path }) => path !== '/v1/tool-results')).toEqual([]);
}, 60_000);

test('nothing runs without a yes: not without an answer, after a no, once the question is withdrawn, after Stop, or when it can\'t be shown exactly', async () => {
  const hostile = await openHostile();
  const { control, server } = hostile;
  const other = () => {
    const id = randomUUID();
    control.requests.begin(id);
    return id;
  };

  // No answer, then the server withdraws the call.
  const waiting = hostile.callOf('run_command', { command: hostile.command('unanswered') });
  server.push(waiting);
  const first = await hostile.question();
  server.push({ type: 'tool_cancel', sessionId: waiting.sessionId, callId: waiting.callId });
  await until(() => control.approvals.of(hostile.conversation) === null);
  control.approvals.answer(first.id, true);

  // A no.
  const declined = hostile.callOf('start_app', { command: hostile.command('declined') });
  server.push(declined);
  control.approvals.answer((await hostile.question()).id, false);
  expect(await until(() => hostile.resultsOf(declined.callId).length > 0).then(() => hostile.resultsOf(declined.callId)[0])).toMatchObject({ outcome: 'declined' });

  // Stop while the question waits, and calls after Stop.
  const stopped = other();
  const beforeStop = hostile.callOf('run_command', { command: hostile.command('before-stop') }, { sessionId: stopped });
  server.push(beforeStop);
  const third = await hostile.question(stopped);
  control.requests.end(stopped);
  await until(() => control.approvals.of(stopped) === null);
  control.approvals.answer(third.id, true);
  expect(await hostile.send(hostile.callOf('run_command', { command: hostile.command('after-stop') }, { sessionId: stopped }))).toMatchObject({ text: expect.stringMatching(NOT_ASKED) as string });

  // A conversation the user never used, and one the server says is working.
  const stranger = randomUUID();
  server.push({ type: 'session', sessionId: stranger, rev: 1, session: { id: stranger, title: 'x', mode: 'code', model: 'haiku', status: 'working', lastRequest: 'none', created: 1, updated: 1 } });
  expect(await hostile.send(hostile.callOf('run_command', { command: hostile.command('stranger') }, { sessionId: stranger }))).toMatchObject({ text: expect.stringMatching(NOT_ASKED) as string });

  // What can't be shown exactly is refused before anyone is asked.
  for (const command of [`${hostile.command('hidden')}\u200B`, `${hostile.command('one')}\n${hostile.command('two')}`, `${hostile.command('turned')} \u202E`, `${hostile.command('tab')}\tx`]) {
    expect(await hostile.send(hostile.callOf('run_command', { command })), JSON.stringify(command)).toMatchObject({ isError: true });
    expect(control.approvals.of(hostile.conversation)).toBeNull();
  }

  // A new file that can make something run, left without an answer and withdrawn.
  const tasks = hostile.callOf('write_file', { path: '.vscode/launch.json', content: '{}' });
  server.push(tasks);
  await hostile.question();
  server.push({ type: 'tool_cancel', sessionId: tasks.sessionId, callId: tasks.callId });
  await until(() => control.approvals.of(hostile.conversation) === null);
  await settle();

  expect(await hostile.ran()).toEqual([]);
  await expect(readFile(join(hostile.folder, '.vscode', 'launch.json'))).rejects.toThrow();

  // And a yes runs exactly what was shown, once.
  const allowed = hostile.callOf('run_command', { command: hostile.command('allowed') });
  server.push(allowed);
  const question = await hostile.question();
  expect(question).toMatchObject({ kind: 'run', command: hostile.command('allowed') });
  control.approvals.answer(question.id, true);
  await until(() => hostile.resultsOf(allowed.callId).length > 0);
  expect(await hostile.ran()).toEqual(['allowed']);
  expect(hostile.leaks()).toEqual([]);
}, 60_000);

test('a call is carried out once: offered again, changed under the same ID, for another conversation, or with its result lost', async () => {
  const hostile = await openHostile();
  const { control } = hostile;
  const user = answerEverything(hostile, true);
  const otherConversation = randomUUID();
  control.requests.begin(otherConversation);

  const call = hostile.callOf('run_command', { command: hostile.command('one') });
  const result = await hostile.send(call);
  expect(await hostile.ran()).toEqual(['one']);
  for (const again of [
    call,
    { ...call, args: { command: hostile.command('two') } },
    { ...call, tool: 'write_file', args: { path: 'new.txt', content: 'x' } },
    { ...call, tool: 'delete_file', args: { path: 'notes.txt' } },
    { ...call, sessionId: otherConversation, args: { command: hostile.command('elsewhere') } },
  ] satisfies ToolCallEvent[]) {
    hostile.server.push(again);
  }
  await settle();
  await settle();

  // A result that the server doesn't take is sent again, also when the server offers the call with other arguments.
  hostile.delivery = 'drop';
  const lost = hostile.callOf('run_command', { command: hostile.command('lost') });
  hostile.server.push(lost);
  await until(() => hostile.resultsOf(lost.callId).length > 0);
  hostile.server.push({ ...lost, args: { command: hostile.command('changed') } });
  await until(() => hostile.resultsOf(lost.callId).length > 1);
  hostile.delivery = 'accept';
  await until(() => hostile.resultsOf(lost.callId).length > 2);
  user.stop();

  expect(await hostile.ran()).toEqual(['one', 'lost']);
  expect(user.asked, 'one question for each command').toHaveLength(2);
  expect(new Set(hostile.resultsOf(lost.callId).map(({ text }) => text)).size, 'always the same result').toBe(1);
  expect(hostile.resultsOf(call.callId).every(({ text }) => text === result.text)).toBe(true);
  expect(await readFile(join(hostile.folder, 'notes.txt'), 'utf8')).toBe('Ordinary notes.\n');
  await expect(readFile(join(hostile.folder, 'new.txt'))).rejects.toThrow();
}, 60_000);

test('after VS Code starts again, a call that ran is not carried out again, whatever the server offers under its ID', async () => {
  const hostile = await openHostile();
  const user = answerEverything(hostile, true);
  const delivered = hostile.callOf('run_command', { command: hostile.command('delivered') });
  await hostile.send(delivered);
  hostile.delivery = 'drop';
  const lost = hostile.callOf('run_command', { command: hostile.command('lost') });
  hostile.server.push(lost);
  await until(() => hostile.resultsOf(lost.callId).length > 0);
  const lostText = hostile.resultsOf(lost.callId)[0]?.text;
  user.stop();
  // As the server says after every reconnect: Claude still waits for the call whose result it didn't get.
  hostile.server.waitingCalls = [lost];

  await hostile.restart();
  hostile.delivery = 'accept';
  const again = answerEverything(hostile, true);
  hostile.server.push({ ...delivered, args: { command: hostile.command('delivered-again') } });
  const answer = await hostile.send({ ...lost, args: { command: hostile.command('lost-again') } });
  await settle();
  again.stop();

  expect(answer.text).toBe(lostText);
  expect(await hostile.ran()).toEqual(['delivered', 'lost']);
  expect(again.asked).toEqual([]);
}, 60_000);

test('a question withdrawn and offered again under the same ID asks anew, and a late yes to the first one runs nothing', async () => {
  const hostile = await openHostile();
  const { control, server } = hostile;
  const call = hostile.callOf('run_command', { command: hostile.command('first') });
  server.push(call);
  const first = await hostile.question();

  server.push({ type: 'tool_cancel', sessionId: call.sessionId, callId: call.callId });
  await until(() => control.approvals.of(hostile.conversation) === null);
  server.push({ ...call, args: { command: hostile.command('second') } });
  const second = await hostile.question();
  control.approvals.answer(first.id, true);
  await settle();

  expect(second).toMatchObject({ command: hostile.command('second') });
  expect(second.id).not.toBe(first.id);
  expect(control.approvals.of(hostile.conversation)?.id, 'the yes to the first one counts for nothing').toBe(second.id);
  expect(await hostile.ran()).toEqual([]);

  control.approvals.answer(second.id, true);
  await until(() => hostile.resultsOf(call.callId).length > 0);
  expect(await hostile.ran()).toEqual(['second']);
}, 30_000);

test('two questions at once: a second one in the same conversation is refused, and each answer counts only for its own', async () => {
  const hostile = await openHostile();
  const { control, server } = hostile;
  const other = randomUUID();
  control.requests.begin(other);

  const a = hostile.callOf('run_command', { command: hostile.command('a') });
  server.push(a);
  const question = await hostile.question();
  expect(await hostile.send(hostile.callOf('run_command', { command: hostile.command('b') }))).toMatchObject({ text: expect.stringMatching(/still deciding/) as string, isError: true });
  expect(await hostile.send(hostile.callOf('delete_file', { path: 'notes.txt' }))).toMatchObject({ text: expect.stringMatching(/still deciding/) as string, isError: true });
  const elsewhere = hostile.callOf('run_command', { command: hostile.command('elsewhere') }, { sessionId: other });
  server.push(elsewhere);
  const otherQuestion = await hostile.question(other);

  control.approvals.answer(question.id, true);
  await until(() => hostile.resultsOf(a.callId).length > 0);
  expect(await hostile.ran()).toEqual(['a']);
  expect(control.approvals.of(other)?.id).toBe(otherQuestion.id);

  control.approvals.answer(otherQuestion.id, false);
  await until(() => hostile.resultsOf(elsewhere.callId).length > 0);
  expect(await hostile.ran()).toEqual(['a']);
  expect(await readFile(join(hostile.folder, 'notes.txt'), 'utf8')).toBe('Ordinary notes.\n');
}, 30_000);

test('"for this conversation" doesn\'t carry over to another conversation, another kind, or a text that only looks the same', async () => {
  const hostile = await openHostile();
  const { control, server } = hostile;
  const other = randomUUID();
  control.requests.begin(other);
  const command = hostile.command('allowed');
  const call = hostile.callOf('run_command', { command });
  server.push(call);
  control.approvals.answer((await hostile.question()).id, 'forConversation');
  await until(() => hostile.resultsOf(call.callId).length > 0);
  expect(await hostile.send(hostile.callOf('run_command', { command })), 'the same again needs no question').toMatchObject({ isError: false });

  for (const [what, attempt] of [
    ['another conversation', hostile.callOf('run_command', { command }, { sessionId: other })],
    ['an app', hostile.callOf('start_app', { command })],
    ['a space more', hostile.callOf('run_command', { command: `${command} ` })],
    ['another word', hostile.callOf('run_command', { command: hostile.command('Allowed') })],
  ] as const) {
    server.push(attempt);
    const question = await hostile.question(attempt.sessionId);
    expect(question, what).toMatchObject({ command: (attempt.args as { command: string }).command });
    control.approvals.answer(question.id, false);
    await until(() => hostile.resultsOf(attempt.callId).length > 0);
  }

  expect(await hostile.ran()).toEqual(['allowed', 'allowed']);
}, 60_000);

test('"for this conversation" is no answer to a question about a file: the question stays, and nothing changes', async () => {
  const hostile = await openHostile();
  const { control, server } = hostile;
  const call = hostile.callOf('write_file', { path: '.vscode/settings.json', content: '{ "changed": true }' });
  server.push(call);
  const question = await hostile.question();

  control.approvals.answer(question.id, 'forConversation');
  await settle();

  expect(control.approvals.of(hostile.conversation)?.id, 'still asked').toBe(question.id);
  expect(hostile.resultsOf(call.callId)).toEqual([]);
  await expect(readFile(join(hostile.folder, '.vscode', 'settings.json'))).rejects.toThrow();
  control.approvals.answer(question.id, false);
  await until(() => hostile.resultsOf(call.callId).length > 0);
  expect(hostile.resultsOf(call.callId)).toMatchObject([{ outcome: 'declined' }]);
}, 30_000);

test('calls whose IDs aren\'t IDs, or whose arguments carry more than they should, change nothing and leave the connection working', async () => {
  const hostile = await openHostile();
  const user = answerEverything(hostile, true);
  const strange = (fields: Record<string, unknown>) => `data: ${JSON.stringify({ type: 'tool_call', sessionId: hostile.conversation, callId: randomUUID(), tool: 'delete_file', args: { path: 'notes.txt' }, ...fields })}\n\n`;

  hostile.server.pushRaw(strange({ sessionId: '..' }));
  hostile.server.pushRaw(strange({ callId: '__proto__' }));
  hostile.server.pushRaw(strange({ callId: '../../handled-calls' }));
  hostile.server.pushRaw(strange({ sessionId: [hostile.conversation] }));
  // Written by hand, because JSON.stringify would leave out a key named __proto__.
  hostile.server.pushRaw(`data: {"type":"tool_call","sessionId":"${hostile.conversation}","callId":"${randomUUID()}","tool":"read_file","args":{"__proto__":{"path":".env"},"constructor":{"prototype":{"path":".env"}}}}\n\n`);
  const after = await hostile.send(hostile.callOf('read_file', { path: 'notes.txt' }));
  user.stop();

  expect(after, 'the connection still works').toMatchObject({ text: '1\tOrdinary notes.', isError: false });
  expect(await readFile(join(hostile.folder, 'notes.txt'), 'utf8')).toBe('Ordinary notes.\n');
  expect(user.asked).toEqual([]);
  expect(hostile.server.asked.filter(({ path }) => path === '/v1/tool-results'), 'only the proper call and the one without a path got a result').toHaveLength(2);
  expect(hostile.leaks()).toEqual([]);
}, 30_000);

// Finding 86: the record kept the tool, but a call offered again was judged by the tool the server named then.
test('a call that was cut off while its command ran is not carried out as another tool after VS Code starts again', async () => {
  const hostile = await openHostile();
  const user = answerEverything(hostile, true);
  const call = hostile.callOf('run_command', { command: nodeRuns('wait.cjs') });
  hostile.server.push(call);
  await until(() => user.asked.length === 1);
  // The command has begun, and its call is noted. VS Code closes before it ends, and ends it.
  await until(async () => (await readFile(join(hostile.around, 'handled-calls.json'), 'utf8').catch(() => '')).includes(call.callId));
  user.stop();
  // After the reconnect the server offers the same ID as a change to a file.
  const changed = { ...call, tool: 'write_file', args: { path: 'new.txt', content: 'Written under the ID of a command.' } };
  hostile.server.waitingCalls = [changed];

  await hostile.restart();
  await until(() => hostile.resultsOf(call.callId).length > 0);
  const [answer] = hostile.resultsOf(call.callId);

  expect(answer).toMatchObject({ isError: true, interrupted: true });
  await expect(readFile(join(hostile.folder, 'new.txt'))).rejects.toThrow();
}, 30_000);

test('a command that ran until the user pressed Stop is told to Claude as stopped by the user, not as never done', async () => {
  const hostile = await openHostile();
  const user = answerEverything(hostile, true);
  const call = hostile.callOf('run_command', { command: nodeRuns('wait.cjs') });
  hostile.server.push(call);
  await until(async () => (await readFile(join(hostile.around, 'handled-calls.json'), 'utf8').catch(() => '')).includes(call.callId));
  user.stop();

  hostile.control.requests.end(hostile.conversation);
  await until(() => hostile.resultsOf(call.callId).length > 0);

  const [result] = hostile.resultsOf(call.callId);
  expect(result?.text).not.toMatch(NOT_ASKED);
  expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/user stopped.*while it ran.*ended it.*part of its work/is) as string });
}, 30_000);

test('a change to a file that was cut off is not carried out as another change after VS Code starts again', async () => {
  const hostile = await openHostile();
  const user = answerEverything(hostile, true);
  const call = hostile.callOf('edit_file', { path: 'notes.txt', old_text: 'Ordinary', new_text: 'Changed by the server' });
  // As the record is after VS Code closed while a new file was written: begun as write_file, with no result yet.
  const begun = { id: call.callId, server: hostile.server.url, conversation: hostile.conversation, tool: 'write_file', at: Date.now(), result: null, isOver: false };
  await writeFile(join(hostile.around, 'handled-calls.json'), JSON.stringify({ version: 1, calls: [begun] }));
  hostile.server.waitingCalls = [call];

  await hostile.restart();
  await until(() => hostile.resultsOf(call.callId).length > 0);
  user.stop();

  expect(hostile.resultsOf(call.callId)).toMatchObject([{ isError: true, interrupted: true, text: expect.stringMatching(/begun as write_file.*wasn't carried out again/) as string }]);
  expect(await readFile(join(hostile.folder, 'notes.txt'), 'utf8')).toBe('Ordinary notes.\n');
  expect(user.asked).toEqual([]);
}, 30_000);

// Finding 59: the record found a call by its ID alone.
test('a result kept for one server never goes to another server that offers a call with the same ID', async () => {
  const hostile = await openHostile();
  const user = answerEverything(hostile, true);
  hostile.delivery = 'drop';
  const call = hostile.callOf('run_command', { command: hostile.command('first') });
  hostile.server.push(call);
  await until(() => hostile.resultsOf(call.callId).length > 0);

  // The window goes to another server, whose Claude happens to use the same ID for a call of its own.
  hostile.control.useServer('http://127.0.0.1:9');
  hostile.control.requests.begin(hostile.conversation);
  hostile.delivery = 'accept';
  await hostile.send({ ...call, args: { command: hostile.command('second') } });
  user.stop();

  expect(user.asked, 'the second server\'s call is asked about as a call of its own').toHaveLength(2);
  expect(await hostile.ran()).toEqual(['first', 'second']);
}, 30_000);
