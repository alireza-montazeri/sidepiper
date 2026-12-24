import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { ServerEvent, ToolCallEvent, ToolResult } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { controlClock, passTime, settle, until } from '../../../../test/support/clock';
import { memoryInUse } from '../../../../test/support/memory';
import type { ProjectFolder } from '../../src/workspace/toolCallControl';
import type { HeldRequest } from '../panel/support/scriptedServer';
import { aboutCode, openCalls, read, remove, SLOW_TO_SEARCH, slowSearch } from './support/calls';
import { temporaryFolder, type Files } from './support/project';
import { nodeRuns, PROGRAMS, setForTest, stillRunning, untilStarted } from './support/programs';

const NOBODY_ASKED = { text: expect.stringMatching(/user isn't waiting.*ask the user/is) as string, isError: true };

test('a call for a conversation the user never wrote in is not carried out, and Claude is told', async () => {
  const { server, started } = await openCalls({ 'notes.txt': 'The marker word is albatross.' });
  const conversation = randomUUID();

  // As a server that was taken over could say.
  server.push(aboutCode(conversation, 'working', 1));
  const call = read(conversation, 'notes.txt');
  server.push(call);

  const result = await server.next('POST', '/v1/tool-results');
  expect(result.body).toEqual({ sessionId: conversation, callId: call.callId, ...NOBODY_ASKED });
  result.answer(200, {});
  await settle();
  expect(started(), 'nothing was looked at').toBe(0);
});

test('calls are carried out from the moment the user sends a message until the request has ended, and again after the next message', async () => {
  const { server, control, answerTo } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = randomUUID();
  const FOUND = { text: '1\talbatross', isError: false };

  const message = control.requests.begin(conversation);
  expect(await answerTo(read(conversation, 'notes.txt')), 'before the server has answered the message').toMatchObject(FOUND);
  message.arrived(aboutCode(conversation, 'working', 100).session);
  // The news of the empty conversation, from before the message. Events and answers come over different connections.
  server.push(aboutCode(conversation, 'idle', 99));
  expect(await answerTo(read(conversation, 'notes.txt'))).toMatchObject(FOUND);

  server.push(aboutCode(conversation, 'idle', 200));
  expect(await answerTo(read(conversation, 'notes.txt')), 'after the reply has ended').toMatchObject(NOBODY_ASKED);
  server.push(aboutCode(conversation, 'working', 300));
  expect(await answerTo(read(conversation, 'notes.txt')), 'the server alone says that there is a new request').toMatchObject(NOBODY_ASKED);

  control.requests.begin(conversation);
  expect(await answerTo(read(conversation, 'notes.txt'))).toMatchObject(FOUND);
});

test.each<[string, (window: Awaited<ReturnType<typeof openCalls>>, conversation: string) => void]>([
  ['the server has refused the message', ({ control }, conversation) => { control.requests.begin(conversation).refused(); }],
  ['the user has stopped Claude or deleted the conversation, whatever the server says', ({ server, control }, conversation) => {
    control.requests.begin(conversation).arrived(aboutCode(conversation, 'working', 100).session);
    control.requests.end(conversation);
    server.push(aboutCode(conversation, 'working', 200));
  }],
  ['the conversation was deleted on the server', ({ server, control }, conversation) => {
    control.requests.begin(conversation).arrived(aboutCode(conversation, 'working', 100).session);
    server.push({ type: 'session_deleted', sessionId: conversation, rev: 101 });
  }],
])('once %s, its calls are not carried out', async (_when, act) => {
  const window = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = randomUUID();

  act(window, conversation);

  expect(await window.answerTo(read(conversation, 'notes.txt'))).toMatchObject(NOBODY_ASKED);
});

test('a message that the server refused, because Claude still works on the one before, changes nothing', async () => {
  const { control, answerTo } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = randomUUID();
  control.requests.begin(conversation).arrived(aboutCode(conversation, 'working', 100).session);

  control.requests.begin(conversation).refused();

  expect(await answerTo(read(conversation, 'notes.txt'))).toMatchObject({ isError: false });
});

test('what was found before the user stopped Claude doesn\'t leave the computer afterwards', async () => {
  const { server, control } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = randomUUID();
  control.requests.begin(conversation);
  const call = read(conversation, 'notes.txt');
  server.push(call);
  const first = await server.next('POST', '/v1/tool-results');
  first.drop();

  control.requests.end(conversation);
  server.push(call);

  expect((await server.next('POST', '/v1/tool-results')).body).toMatchObject(NOBODY_ASKED);
});

test('a call that waits while VS Code starts again is carried out, for as long as the request of the user goes on', async () => {
  const { server, control, restart, answerTo } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = server.conversation([], { mode: 'code', status: 'working', updated: 100 });
  control.requests.begin(conversation.id);
  server.waitingCalls = [read(conversation.id, 'notes.txt')];

  await restart();
  const result = await server.next('POST', '/v1/tool-results');
  expect(result.body).toMatchObject({ callId: server.waitingCalls[0]?.callId, text: '1\talbatross', isError: false });
  result.answer(200, {});

  conversation.summary = { ...conversation.summary, status: 'idle', updated: 200 };
  server.waitingCalls = [];
  await restart();
  expect(await answerTo(read(conversation.id, 'notes.txt')), 'it ended while VS Code was closed').toMatchObject(NOBODY_ASKED);
});

test('a conversation that was deleted while VS Code was closed is forgotten, even if the server has it again later', async () => {
  const { server, control, restart, answerTo } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = server.conversation([], { mode: 'code', status: 'working', updated: 100 });
  control.requests.begin(conversation.id);
  server.conversations.clear();
  await restart();

  server.conversations.set(conversation.id, conversation);
  await restart();

  expect(await answerTo(read(conversation.id, 'notes.txt'))).toMatchObject(NOBODY_ASKED);
});

test('what the user asked for on one server counts for no other, also not after going back', async () => {
  const { server, control, restart, answerTo } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = server.conversation([], { mode: 'code', status: 'working', updated: 100 });
  control.requests.begin(conversation.id);
  control.useServer(null);
  control.useServer(server.url);
  expect(await answerTo(read(conversation.id, 'notes.txt')), 'the same server, after a new key').toMatchObject({ isError: false });

  control.useServer('http://192.168.1.20:8765');
  expect(await answerTo(read(conversation.id, 'notes.txt'))).toMatchObject(NOBODY_ASKED);
  control.useServer(server.url);
  expect(await answerTo(read(conversation.id, 'notes.txt'))).toMatchObject(NOBODY_ASKED);
  await restart();
  expect(await answerTo(read(conversation.id, 'notes.txt'))).toMatchObject(NOBODY_ASKED);
});

test('of many calls at once only a few run at the same time, and the others wait their turn', async () => {
  const { server, control, started } = await openCalls(SLOW_TO_SEARCH);
  const conversation = randomUUID();
  control.requests.begin(conversation);
  const calls = Array.from({ length: 24 }, () => slowSearch(conversation));

  for (const call of calls) control.onEvent(call);
  // Long enough to begin any number of searches, and far too short to finish one.
  await new Promise((resolve) => setImmediate(resolve));
  expect(started()).toBeGreaterThan(0);
  expect(started()).toBeLessThanOrEqual(8);

  const results = [];
  while (results.length < calls.length) {
    const result = await server.next('POST', '/v1/tool-results');
    results.push(result.body);
    result.answer(200, {});
  }
  expect(results).toEqual(expect.arrayContaining(calls.map(({ callId }) => expect.objectContaining({ callId, text: 'a.log:2: albatross\nb.log:2: albatross', isError: false }) as object)));
});

test('past a hundred waiting calls, Claude is told that it is too much', async () => {
  const { server, control } = await openCalls(SLOW_TO_SEARCH);
  const conversation = randomUUID();
  control.requests.begin(conversation);

  for (let count = 0; count < 150; count += 1) server.push(slowSearch(conversation));

  expect((await server.next('POST', '/v1/tool-results')).body).toMatchObject({ text: expect.stringMatching(/too many.*fewer at once/is) as string, isError: true });
});

const sameCall = randomUUID();

test.each<[string, (conversation: string) => ServerEvent[]]>([
  ['new calls', (conversation) => [read(conversation, 'notes.txt')]],
  ['one call again and again', (conversation) => [{ ...read(conversation, 'notes.txt'), callId: sameCall }]],
  ['calls that it withdraws at once', () => {
    const call = read(randomUUID(), 'notes.txt');
    return [call, { type: 'tool_cancel', sessionId: call.sessionId, callId: call.callId }];
  }],
])('a server that sends %s without end, and takes no result, gets only so many requests at once', async (_what, events) => {
  const { server, control } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = randomUUID();
  control.requests.begin(conversation);

  for (let round = 0; round < 20; round += 1) {
    for (let count = 0; count < 50; count += 1) for (const event of events(conversation)) server.push(event);
    await settle();
  }

  expect(server.asked.length).toBeGreaterThan(0);
  expect(server.asked.length).toBeLessThanOrEqual(250);
});

test('a call that is offered again is carried out once, and gets the same result', async () => {
  const { server, control, started } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = randomUUID();
  control.requests.begin(conversation);
  const call = read(conversation, 'notes.txt');
  server.push(call);
  const lost = await server.next('POST', '/v1/tool-results');

  server.push(call);
  const again = await server.next('POST', '/v1/tool-results');
  expect(again.body, 'the first was lost with its connection, without a word').toEqual(lost.body);
  again.answer(200, {});
  await settle();
  server.push(call);
  await settle();

  expect(started()).toBe(1);
  expect(server.asked, 'once the server has it, it is not sent again').toHaveLength(2);
});

test('calls that are done take no memory', async () => {
  const { server, control, answerTo } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = randomUUID();
  control.requests.begin(conversation);
  const before = await memoryInUse();

  for (let count = 0; count < 40; count += 1) {
    const call = read(conversation, 'notes.txt');
    // As large as an event may be, so that forgotten ones show. The tool refuses it.
    expect(await answerTo({ ...call, args: { path: 'notes.txt', filler: 'x'.repeat(1024 * 1024) } })).toMatchObject({ isError: true });
  }

  expect((await memoryInUse()) - before).toBeLessThan(10 * 1024 * 1024);
  expect(server.asked).toHaveLength(40);
});

const BY_SIDEPIPER = { error: 'This request arrived damaged. Try again.' };
const BY_A_FIREWALL = '<html>Your request was blocked.</html>';

/** A call whose result the server has just been sent. The clock only moves when the test moves it. */
async function sendResult() {
  controlClock();
  const { server, control } = await openCalls({ 'notes.txt': 'albatross' });
  const conversation = randomUUID();
  control.requests.begin(conversation);
  const call = read(conversation, 'notes.txt');
  server.push(call);
  const result = await server.next('POST', '/v1/tool-results');
  expect(result.body).toMatchObject({ callId: call.callId, text: '1\talbatross' });
  return {
    server,
    result,
    ofThisCall: { sessionId: conversation, callId: call.callId },
    /** Longer than the longest wait before another try, and shorter than the silence that ends a connection. Over once there is one. */
    waitLong: async () => {
      const { length } = server.asked;
      await settle();
      await passTime(35_000, () => server.asked.length > length);
    },
  };
}

test.each([
  [400, BY_SIDEPIPER],
  [403, BY_A_FIREWALL],
  [413, BY_A_FIREWALL],
])('a result refused with %i, which the same one always would be, is not sent again: Claude gets a short error once', async (status, body) => {
  const { server, result, ofThisCall, waitLong } = await sendResult();

  result.answer(status, body);

  const instead = await server.next('POST', '/v1/tool-results');
  expect(instead.body).toEqual({ ...ofThisCall, text: expect.stringMatching(/wasn't accepted.*smaller part.*go on without/is) as string, isError: true });
  instead.answer(200, {});
  await waitLong();
  expect(server.asked).toHaveLength(2);
});

test('if the server refuses even the short error, nothing more is sent', async () => {
  const { server, result, waitLong } = await sendResult();

  result.answer(400, BY_SIDEPIPER);
  (await server.next('POST', '/v1/tool-results')).answer(400, BY_SIDEPIPER);

  await waitLong();
  expect(server.asked).toHaveLength(2);
});

test('a short error that a firewall holds back is tried again, because Claude would wait for a day without it', async () => {
  const { server, result, waitLong } = await sendResult();
  result.answer(403, BY_A_FIREWALL);
  const instead = await server.next('POST', '/v1/tool-results');

  instead.answer(403, BY_A_FIREWALL);
  await waitLong();

  expect((await server.next('POST', '/v1/tool-results')).body).toEqual(instead.body);
});

test.each<[string, (result: HeldRequest) => void]>([
  ['401, as after a changed key', (result) => { result.answer(401, { error: 'The access key is missing or not correct.' }); }],
  ['404 from something that isn\'t SidePiper', (result) => { result.answer(404, BY_A_FIREWALL); }],
  ['408, because it took too long to arrive', (result) => { result.answerEmpty(408); }],
  ['429, because there are too many requests', (result) => { result.answer(429, BY_A_FIREWALL); }],
  ['500, because the server had a problem', (result) => { result.answer(500, BY_SIDEPIPER); }],
  ['no answer at all', (result) => { result.drop(); }],
])('a result that got %s is sent again as it is', async (_what, refuse) => {
  const { server, result, waitLong } = await sendResult();

  refuse(result);
  await waitLong();

  expect((await server.next('POST', '/v1/tool-results')).body).toEqual(result.body);
});

/** A conversation in which Claude wants to delete "a.txt", and SidePiper asks the user about it. */
async function askAbout(files: Files = {}) {
  const window = await openCalls({ 'a.txt': 'one', 'notes.txt': 'albatross', ...files });
  const { server, control } = window;
  const conversation = randomUUID();
  const message = control.requests.begin(conversation);
  const call = remove(conversation, 'a.txt');
  server.push(call);
  await until(() => control.approvals.of(conversation) !== null);
  const question = control.approvals.of(conversation);
  if (!question) throw new Error('Nobody was asked.');
  return { ...window, conversation, message, call, question, files: () => readdir(window.folder) };
}

test("a command whose program isn't installed sends the program with its result, and once more without it to a server from before, which refuses it", async () => {
  const { server, control, conversation } = await askAbout();
  control.approvals.answer(control.approvals.of(conversation)?.id ?? '', false);
  await server.next('POST', '/v1/tool-results');
  setForTest({ PATH: await temporaryFolder() });
  server.push({ type: 'tool_call', sessionId: conversation, callId: randomUUID(), tool: 'run_command', args: { command: 'npm test' } });
  await until(() => control.approvals.of(conversation) !== null);
  control.approvals.answer(control.approvals.of(conversation)?.id ?? '', true);

  const result = await server.next('POST', '/v1/tool-results');
  const { missingProgram, ...withoutIt } = result.body as ToolResult;
  expect(missingProgram).toBe('npm');
  expect(withoutIt.text).toMatch(/^npm isn't installed on the user's computer\./);
  result.answer(400, { error: 'This request arrived damaged. Try again.' });

  const again = await server.next('POST', '/v1/tool-results');
  expect(again.body).toEqual(withoutIt);
  again.answer(200, {});
}, 20_000);

test('questions that wait for the user take no place of other calls, however many there are', async () => {
  const { server, control, answerTo } = await openCalls({ 'a.txt': 'one', 'notes.txt': 'albatross' });
  const conversations = Array.from({ length: 6 }, () => randomUUID());
  for (const conversation of conversations) {
    control.requests.begin(conversation);
    server.push(remove(conversation, 'a.txt'));
  }
  await until(() => conversations.every((conversation) => control.approvals.of(conversation) !== null));

  expect(await answerTo(read(conversations[0] ?? '', 'notes.txt'))).toMatchObject({ text: '1\talbatross' });
});

test('a yes counts once, and a call that is offered again meanwhile or afterwards neither asks nor changes anything again', async () => {
  const { server, control, conversation, call, question, files } = await askAbout();
  server.waitingCalls = [call];
  server.dropStreams();
  await until(() => server.streams === 1);
  server.push(call);
  await settle();
  expect(control.approvals.of(conversation)?.id, 'still the same question').toBe(question.id);

  control.approvals.answer(question.id, true);
  const lost = await server.next('POST', '/v1/tool-results');
  expect(lost.body).toMatchObject({ callId: call.callId, text: 'Deleted a.txt.', isError: false, outcome: 'deleted' });
  expect(await files()).toEqual(['notes.txt']);
  lost.drop();
  server.push(call);

  const again = await server.next('POST', '/v1/tool-results');
  expect(again.body).toEqual(lost.body);
  expect(control.approvals.of(conversation)).toBeNull();
});

test.each<[string, (window: Awaited<ReturnType<typeof askAbout>>) => void]>([
  ['the server withdraws the call', ({ server, call: { sessionId, callId } }) => { server.push({ type: 'tool_cancel', sessionId, callId }); }],
  ['the user stops Claude or deletes the conversation', ({ control, conversation }) => { control.requests.end(conversation); }],
  ['the conversation is deleted on the server', ({ server, conversation }) => { server.push({ type: 'session_deleted', sessionId: conversation, rev: 1 }); }],
  ['the user disconnects', ({ control }) => { control.requests.clear(); }],
  ['the user connects to another server', ({ control }) => { control.useServer('http://192.168.1.20:8765'); }],
  ['SidePiper ends', ({ control }) => { void control.dispose(); }],
])('the question goes, and a late yes changes nothing, once %s', async (_when, act) => {
  const window = await askAbout();
  const { control, conversation, question, files } = window;

  act(window);
  await until(() => control.approvals.of(conversation) === null);
  control.approvals.answer(question.id, true);
  await settle();

  expect(await files()).toEqual(['a.txt', 'notes.txt']);
});

/** A conversation in which the user allowed a command that started three programs, which still run. */
async function runChain() {
  const window = await askAbout(PROGRAMS);
  const { server, control, conversation, folder } = window;
  control.approvals.answer(window.question.id, true);
  await server.next('POST', '/v1/tool-results');
  server.push({ type: 'tool_call', sessionId: conversation, callId: randomUUID(), tool: 'run_command', args: { command: nodeRuns('chain.cjs') } });
  await until(() => control.approvals.of(conversation) !== null);
  control.approvals.answer(control.approvals.of(conversation)?.id ?? '', true);
  return { ...window, started: await untilStarted(folder, 3) };
}

test.each<[string, (window: Awaited<ReturnType<typeof runChain>>) => void]>([
  ['the user stops Claude or deletes the conversation', ({ control, conversation }) => { control.requests.end(conversation); }],
  ['the conversation is deleted on the server', ({ server, conversation }) => { server.push({ type: 'session_deleted', sessionId: conversation, rev: 1 }); }],
  ['the user disconnects', ({ control }) => { control.requests.clear(); }],
  ['the user connects to another server', ({ control }) => { control.useServer('http://192.168.1.20:8765'); }],
  ['SidePiper ends', ({ control }) => { void control.dispose(); }],
])('a command that runs ends with everything it started, whatever the server says, once %s', async (_when, act) => {
  const window = await runChain();

  act(window);

  await until(async () => (await stillRunning(window.started)).length === 0);
}, 20_000);

/** A conversation in which the user allowed an app, which has started and runs. */
async function runApp() {
  const window = await askAbout(PROGRAMS);
  const { server, control, conversation, folder } = window;
  control.approvals.answer(window.question.id, true);
  await server.next('POST', '/v1/tool-results');
  server.push({ type: 'tool_call', sessionId: conversation, callId: randomUUID(), tool: 'start_app', args: { command: nodeRuns('serve.cjs') } });
  await until(() => control.approvals.of(conversation) !== null);
  control.approvals.answer(control.approvals.of(conversation)?.id ?? '', true);
  expect((await server.next('POST', '/v1/tool-results')).body).toMatchObject({ text: expect.stringMatching(/^Started app-1\. It listens at/) as string });
  const started = await untilStarted(folder, 1);
  // The server's answer to the user's message, so that its later news counts.
  window.message.arrived(aboutCode(conversation, 'working', 100).session);
  return { ...window, started };
}

test.each<[string, (window: Awaited<ReturnType<typeof runApp>>) => void]>([
  ['Claude finishes', ({ server, conversation }) => { server.push(aboutCode(conversation, 'idle', 200)); }],
  ['the user stops the reply', ({ control, conversation }) => { control.requests.end(conversation); }],
])('an app keeps running when %s, because the user wants to look at it', async (_when, act) => {
  const window = await runApp();

  act(window);
  await until(() => !window.control.requests.has(window.conversation));
  // Long enough for a stop to have ended it, if one had been asked for.
  await new Promise((resolve) => globalThis.setTimeout(resolve, 1_000));

  expect(await stillRunning(window.started)).toEqual(window.started);
}, 20_000);

test.each<[string, (window: Awaited<ReturnType<typeof runApp>>) => void]>([
  ['its conversation is deleted', ({ server, conversation }) => { server.push({ type: 'session_deleted', sessionId: conversation, rev: 1 }); }],
  ['the user disconnects', ({ control }) => { control.leave(); }],
  ['the user connects to another server', ({ control }) => { control.useServer('http://192.168.1.20:8765'); }],
  ['SidePiper ends', ({ control }) => { void control.dispose(); }],
])('an app ends with everything it started once %s', async (_when, act) => {
  const window = await runApp();

  act(window);

  await until(async () => (await stillRunning(window.started)).length === 0);
}, 20_000);

test('as SidePiper ends, it waits until every program that was started has ended', async () => {
  const { control, started } = await runChain();

  await control.dispose();

  expect(await stillRunning(started)).toEqual([]);
}, 20_000);

test('a yes changes nothing if at that very moment the user stops Claude', async () => {
  const { control, conversation, question, files, server } = await askAbout();

  control.approvals.answer(question.id, true);
  control.requests.end(conversation);

  expect((await server.next('POST', '/v1/tool-results')).body).toMatchObject(NOBODY_ASKED);
  expect(await files()).toEqual(['a.txt', 'notes.txt']);
});

test.each<[string, ProjectFolder, RegExp]>([
  ['is no longer trusted', { status: 'restricted' }, /trust this folder/],
  ['is closed', { status: 'noFolder' }, /no folder is open/i],
  ['makes place for another', { status: 'ready', path: '/elsewhere' }, /another folder.*nothing was changed/is],
])('a yes changes nothing if meanwhile the folder %s', async (_what, folder, why) => {
  const { control, changeFolder, question, files, server } = await askAbout();

  changeFolder(folder);
  control.approvals.answer(question.id, true);

  expect((await server.next('POST', '/v1/tool-results')).body).toMatchObject({ isError: true, text: expect.stringMatching(why) as string });
  expect(await files()).toEqual(['a.txt', 'notes.txt']);
});

test('a second question in the same conversation is refused, because Claude makes one change at a time', async () => {
  const { server, control, conversation, question } = await askAbout();

  server.push(remove(conversation, 'notes.txt'));

  expect((await server.next('POST', '/v1/tool-results')).body).toMatchObject({ isError: true, text: expect.stringMatching(/still deciding.*wait/is) as string });
  expect(control.approvals.of(conversation)?.id).toBe(question.id);
});

test('three conversations at work at once stay apart: each answer, withdrawal, "for this conversation", change and app counts for its own only', async () => {
  const { server, control, changes, folder } = await openCalls({ 'a.txt': 'one', 'b.txt': 'two', ...PROGRAMS });
  const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
  for (const conversation of [first, second, third]) control.requests.begin(conversation);
  const take = async () => {
    const result = await server.next('POST', '/v1/tool-results');
    result.answer(200, {});
    return result.body as ToolResult;
  };
  const call = (sessionId: string, tool: string, args: object): ToolCallEvent => ({ type: 'tool_call', sessionId, callId: randomUUID(), tool, args });
  const question = (conversation: string) => control.approvals.of(conversation);
  const quick = nodeRuns('untilStarted.cjs', '0');

  const deleteA = remove(first, 'a.txt');
  const runQuick = call(third, 'run_command', { command: quick });
  const deleteB = remove(second, 'b.txt');
  for (const event of [deleteA, runQuick, deleteB]) server.push(event);
  await until(() => [first, second, third].every((conversation) => question(conversation) !== null));
  const [askedA, askedC] = [question(first)?.id, question(third)?.id];

  control.approvals.answer(question(second)?.id ?? '', true);
  expect(await take()).toMatchObject({ sessionId: second, callId: deleteB.callId, outcome: 'deleted' });
  expect([question(first)?.id, question(second), question(third)?.id]).toEqual([askedA, null, askedC]);
  server.push({ type: 'tool_cancel', sessionId: first, callId: deleteA.callId });
  await until(() => question(first) === null);
  expect(question(third)?.id, 'a withdrawal in one leaves the others').toBe(askedC);
  control.approvals.answer(askedC ?? '', 'forConversation');
  expect(await take()).toMatchObject({ sessionId: third, callId: runQuick.callId, isError: false });

  const again = call(third, 'run_command', { command: quick });
  server.push(again);
  expect(await take(), 'allowed for that conversation').toMatchObject({ sessionId: third, callId: again.callId, isError: false });
  server.push(call(first, 'run_command', { command: quick }));
  await until(() => question(first) !== null);
  expect(question(first)).toMatchObject({ kind: 'run', command: quick });
  server.push(call(first, 'write_file', { path: 'new.txt', content: 'three' }));
  server.push(call(third, 'start_app', { command: nodeRuns('serve.cjs') }));
  await until(() => question(third) !== null);
  control.approvals.answer(question(third)?.id ?? '', true);
  const done = [await take(), await take()];

  expect(done).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sessionId: first, outcome: 'created' }),
      expect.objectContaining({ sessionId: third, text: expect.stringMatching(/^Started app-1/) as string }),
    ]),
  );
  expect([first, second, third].map((conversation) => changes.list(conversation).map(({ path }) => path))).toEqual([['new.txt'], ['b.txt'], []]);
  expect([first, second, third].map((conversation) => control.commands.apps(conversation).length)).toEqual([0, 0, 1]);
  expect((await readdir(folder)).filter((name) => name.endsWith('.txt')).sort()).toEqual(['a.txt', 'new.txt']);
}, 20_000);
