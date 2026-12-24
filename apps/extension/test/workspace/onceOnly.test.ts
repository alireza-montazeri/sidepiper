import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolCallEvent } from '@sidepiper/protocol';
import { expect, onTestFinished, test, vi } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { requestTo, type Relay } from '../../../../test/support/relay';
import { captureOutput } from '../../../server/test/support/captureOutput';
import { never } from '../../../server/test/support/toolServer';
import type { ToolCallControl } from '../../src/workspace/toolCallControl';
import { openCalls, read } from './support/calls';
import { MARK, nodeRuns, PROGRAMS, timesRun } from './support/programs';
import { openServerAndFolder, type Kept, type Window } from './support/window';

const INTERRUPTED = /may or may not have finished.*unknown/is;

test.each<[string, string, (window: Window) => Promise<void>]>([
  ['run_command', 'closes', (window) => window.restart()],
  ['run_command', 'ends at once', (window) => window.restart(window.snapshot())],
  ['start_app', 'closes', (window) => window.restart()],
])('when %s is cut off because VS Code %s, Claude is told afterwards that its result is unknown, and it never runs again', async (tool, _how, restart) => {
  const command = nodeRuns('mark.cjs', 'wait');
  const { chat, folder, openWindow } = await openServerAndFolder({ reply: [{ call: { tool, args: { command } } }, { write: 'I will ask.' }] }, { 'mark.cjs': MARK });
  const window = await openWindow();
  const id = await window.start();
  await window.say(id, 'Run it');
  await window.answer(id, true);
  await until(async () => (await timesRun(folder)) === 1);

  await restart(window);
  await chat.client.ended(id);
  await settle();

  const [received] = await chat.claude.received();
  expect(received).toMatchObject({ tool, isError: true, text: expect.stringMatching(INTERRUPTED) as string });
  expect((await chat.client.load(id)).history[1]).toEqual({ kind: 'step', tool, target: command, status: 'stopped', interrupted: true });
  expect(window.control.approvals.of(id), 'nothing was asked again').toBeNull();
  expect(await timesRun(folder)).toBe(1);
}, 20_000);

test('an app that started before VS Code closed, whose result the server didn\'t get, is told to Claude as ended since, because closing VS Code stopped it', async () => {
  const command = nodeRuns('serve.cjs');
  const { chat, relay, openWindow } = await openServerAndFolder({ reply: [{ call: { tool: 'start_app', args: { command } } }, { write: 'Done.' }] }, { 'serve.cjs': PROGRAMS['serve.cjs'] });
  const window = await openWindow();
  const id = await window.start();
  await window.say(id, 'Start it');
  const lost = relay.lose(requestTo('POST', '/v1/tool-results'), 'there');
  await window.answer(id, true);
  await lost;

  await window.restart();
  await chat.client.ended(id);

  const [received] = await chat.claude.received();
  expect(received?.text).toMatch(/started.*VS Code closed.*stopped it.*doesn't run now/is);
  expect(received?.text).not.toMatch(/keeps running/);
  expect(window.control.approvals.of(id)).toBeNull();
}, 20_000);

test('a command that ended before VS Code closed, whose result the server didn\'t get, gives Claude that result afterwards, and doesn\'t run again', async () => {
  const command = nodeRuns('mark.cjs');
  const { chat, relay, folder, openWindow } = await openServerAndFolder({ reply: [{ call: { tool: 'run_command', args: { command } } }, { write: 'Done.' }] }, { 'mark.cjs': MARK });
  const window = await openWindow();
  const id = await window.start();
  await window.say(id, 'Run it');
  const lost = relay.lose(requestTo('POST', '/v1/tool-results'), 'there');
  await window.answer(id, true);
  await lost;

  await window.restart();
  await chat.client.ended(id);

  expect((await chat.claude.received()).map(({ text, isError }) => ({ text, isError }))).toEqual([{ text: expect.stringMatching(/finished with exit code 0/i) as string, isError: false }]);
  expect(window.control.approvals.of(id)).toBeNull();
  expect(await timesRun(folder)).toBe(1);
}, 20_000);

test.each([
  ['delete_file', { path: 'old.txt' }],
  ['run_command', { command: nodeRuns('mark.cjs') }],
])('a question for %s that waits while VS Code starts again is asked again, and only the yes afterwards carries it out, once', async (tool, args) => {
  const { chat, folder, openWindow } = await openServerAndFolder({ reply: [{ call: { tool, args } }, { write: 'Done.' }] }, { 'mark.cjs': MARK, 'old.txt': 'old' });
  const window = await openWindow();
  const id = await window.start();
  await window.say(id, 'Tidy up');
  await until(() => window.control.approvals.of(id) !== null);

  await window.restart();
  await settle();
  expect(await readdir(folder), 'nothing done before the new yes').toEqual(['mark.cjs', 'old.txt']);
  await window.answer(id, true);
  await chat.client.ended(id);

  expect((await chat.claude.received()).map(({ isError }) => isError)).toEqual([false]);
  expect(await readdir(folder)).toEqual(tool === 'delete_file' ? ['mark.cjs'] : ['mark.cjs', 'old.txt', 'ran.txt']);
  expect(await timesRun(folder)).toBe(tool === 'delete_file' ? 0 : 1);
}, 20_000);

const EDIT = { call: { tool: 'edit_file', args: { path: 'style.css', old_text: '1px', new_text: '11px' } } };

/** Lets the window go on until this moment of the edit, then takes what is on the disk, as VS Code would find it if it ended then. */
const MOMENTS: [string, (window: Window, relay: Relay) => Promise<Kept>][] = [
  [
    'during the change, before the file is replaced',
    async (window, relay) => {
      let checks = 0;
      let taken: Kept | undefined;
      window.hooks.hasUnsavedChanges = () => {
        // The third look is the last one, just before the file is replaced. Saying it is unsaved stops the change there.
        checks += 1;
        if (checks !== 3) return false;
        taken = window.snapshot();
        return true;
      };
      void relay.lose(requestTo('POST', '/v1/tool-results'), 'there');
      await until(() => taken !== undefined);
      return taken ?? never();
    },
  ],
  [
    'after the change, before its result is noted',
    async (window, relay) => {
      let taken: Kept | undefined;
      window.hooks.onChanged = () => (taken ??= window.snapshot());
      void relay.lose(requestTo('POST', '/v1/tool-results'), 'there');
      await until(() => taken !== undefined);
      return taken ?? never();
    },
  ],
  [
    'after its result is noted, before the server has it',
    async (window, relay) => {
      await relay.lose(requestTo('POST', '/v1/tool-results'), 'there');
      return window.snapshot();
    },
  ],
];

const REMOVE = { call: { tool: 'delete_file', args: { path: 'style.css' } } };

test.each(MOMENTS.flatMap(([moment, at], index) => [['an edit', moment, at, false] as const, ['a delete', moment, at, index === 0] as const]))(
  '%s that VS Code ended %s is made exactly once, and Claude gets one result',
  async (what, _moment, at, asksAgain) => {
    const isEdit = what === 'an edit';
    const { chat, relay, folder, openWindow } = await openServerAndFolder({ reply: [isEdit ? EDIT : REMOVE, { write: 'Done.' }] }, { 'style.css': 'a { border: 1px; }' });
    const window = await openWindow();
    const id = await window.start();
    await window.say(id, 'Make the border thicker');
    // Deleting always asks first.
    if (!isEdit) await window.answer(id, true);

    await window.restart(await at(window, relay));
    // It wasn't made, so it is made now, and that asks again.
    if (asksAgain) await window.answer(id, true);
    await chat.client.ended(id);

    expect(await readdir(folder)).toEqual(isEdit ? ['style.css'] : []);
    if (isEdit) expect(await readFile(join(folder, 'style.css'), 'utf8')).toBe('a { border: 11px; }');
    expect((await chat.claude.received()).map(({ isError }) => isError)).toEqual([false]);
    const outcome = isEdit ? 'changed' : 'deleted';
    expect((await chat.client.load(id)).history[1]).toEqual({ kind: 'step', tool: isEdit ? 'edit_file' : 'delete_file', target: 'style.css', status: 'done', outcome });
  },
  20_000,
);

test('an edit that brings a file back to its original, which VS Code ended right after, is told to Claude as done, and is made once', async () => {
  const back = { call: { tool: 'edit_file', args: { path: 'style.css', old_text: '11px', new_text: '1px' } } };
  const { chat, relay, folder, openWindow } = await openServerAndFolder({ reply: [EDIT, back, { write: 'Done.' }] }, { 'style.css': 'a { border: 1px; }' });
  const window = await openWindow();
  const id = await window.start();
  let changes = 0;
  let taken: Kept | undefined;
  window.hooks.onChanged = () => {
    changes += 1;
    if (changes !== 2) return;
    // With the file back to its original, nothing is left to undo, so its record of originals goes.
    void relay.lose(requestTo('POST', '/v1/tool-results'), 'there');
    taken = window.snapshot();
  };
  await window.say(id, 'Make the border thicker, then thin again');
  await until(() => taken !== undefined);

  await window.restart(taken);
  await chat.client.ended(id);

  expect(await readFile(join(folder, 'style.css'), 'utf8')).toBe('a { border: 1px; }');
  expect((await chat.claude.received()).map(({ text, isError }) => ({ text, isError }))).toEqual([
    { text: 'Changed style.css.', isError: false },
    { text: 'Changed style.css.', isError: false },
  ]);
}, 20_000);

/** Drops the connection at one moment of a call, as a network does, and lets the call go on. */
const DROPS: [string, (window: Window, relay: Relay, folder: string) => Promise<void>][] = [
  ['before the call reaches the computer', async (_window, relay, folder) => {
    await writeFile(join(folder, 'go'), '');
    relay.cut();
  }],
  ['while it is carried out', async (window, relay, folder) => {
    let checks = 0;
    window.hooks.hasUnsavedChanges = () => {
      checks += 1;
      if (checks === 3) relay.cut();
      return false;
    };
    // A command waits for the file "go" until the connection is back.
    await until(async () => checks >= 3 || (await timesRun(folder)) === 1);
    if (checks < 3) {
      relay.cut();
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      await writeFile(join(folder, 'go'), '');
    }
  }],
  ['as its result arrives, so that the answer is lost', async (_window, relay, folder) => {
    await writeFile(join(folder, 'go'), '');
    await relay.lose(requestTo('POST', '/v1/tool-results'), 'back');
  }],
];

test.each(DROPS.flatMap(([moment, drop]) => [['an edit', moment, drop] as const, ['a command', moment, drop] as const]))(
  '%s is carried out once when the connection drops %s',
  async (what, _moment, drop) => {
    const call = what === 'an edit' ? EDIT : { call: { tool: 'run_command', args: { command: nodeRuns('mark.cjs', 'go') } } };
    const { chat, relay, folder, openWindow } = await openServerAndFolder({ reply: [call, { write: 'Done.' }] }, { 'mark.cjs': MARK, 'style.css': 'a { border: 1px; }' });
    const window = await openWindow();
    const id = await window.start();
    const dropped = drop(window, relay, folder);
    await window.say(id, 'Do it');
    if (what === 'a command') await window.answer(id, true);
    await dropped;
    await chat.client.ended(id);
    await settle();

    expect((await chat.claude.received()).map(({ isError }) => isError)).toEqual([false]);
    expect(await readFile(join(folder, 'style.css'), 'utf8')).toBe(what === 'an edit' ? 'a { border: 11px; }' : 'a { border: 1px; }');
    expect(await timesRun(folder)).toBe(what === 'an edit' ? 0 : 1);
  },
  20_000,
);

test.each([
  ['a command', { call: { tool: 'run_command', args: { command: nodeRuns('mark.cjs') } } }],
  ['an edit', EDIT],
])('%s that SidePiper can\'t note first is not carried out, and Claude is told why', async (what, call) => {
  const { chat, folder, openWindow } = await openServerAndFolder({ reply: [call, { write: 'Done.' }] }, { 'mark.cjs': MARK, 'style.css': 'a { border: 1px; }' });
  const window = await openWindow();
  // Where the record is written first, before it takes the place of the one before.
  await mkdir(join(window.storage, 'handled-calls.json.new'), { recursive: true });
  const id = await window.start();
  await window.say(id, 'Do it');
  if (what === 'a command') await window.answer(id, true);
  await chat.client.ended(id);

  // A folder in the way is no full drive, so the words say what the system said instead (92).
  const [received] = await chat.claude.received();
  expect(received).toMatchObject({
    isError: true,
    text: expect.stringMatching(/^SidePiper couldn't note on the user's computer that it was doing this, so it wasn't done \(the system said E[A-Z]+\)\. Try it once more\./) as string,
  });
  expect(received?.text).not.toMatch(/full|space/);
  expect(await readFile(join(folder, 'style.css'), 'utf8')).toBe('a { border: 1px; }');
  expect(await timesRun(folder)).toBe(0);
}, 20_000);

// Writing to /dev/full always fails as on a full drive, and only Linux has it.
test.runIf(process.platform === 'linux')("a call that SidePiper can't note because the drive is full is called that, with what the user can do", async () => {
  const { chat, folder, openWindow } = await openServerAndFolder({ reply: [EDIT, { write: 'Done.' }] }, { 'style.css': 'a { border: 1px; }' });
  const window = await openWindow();
  await mkdir(window.storage, { recursive: true });
  await symlink('/dev/full', join(window.storage, 'handled-calls.json.new'));
  const id = await window.start();
  await window.say(id, 'Do it');
  await chat.client.ended(id);

  expect(await chat.claude.received()).toMatchObject([
    {
      isError: true,
      text: "SidePiper couldn't note on the user's computer that it was doing this, because the drive with VS Code's data is full, so it wasn't done. Ask the user to make space on it, then try again.",
    },
  ]);
  expect(await readFile(join(folder, 'style.css'), 'utf8')).toBe('a { border: 1px; }');
}, 20_000);

test('with a damaged record, a command waiting from before VS Code started again is answered as interrupted, and the record is set aside', async () => {
  const command = nodeRuns('mark.cjs');
  const { chat, folder, openWindow } = await openServerAndFolder({ reply: [{ call: { tool: 'run_command', args: { command } } }, { write: 'I will ask.' }] }, { 'mark.cjs': MARK });
  const window = await openWindow();
  const id = await window.start();
  await window.say(id, 'Run it');
  await until(() => window.control.approvals.of(id) !== null);
  await mkdir(window.storage, { recursive: true });
  await writeFile(join(window.storage, 'handled-calls.json'), '{"version":1,"calls":[{"id":');

  await window.restart();
  await chat.client.ended(id);

  expect(await chat.claude.received()).toMatchObject([{ isError: true, text: expect.stringMatching(/lost its note.*result is unknown/is) as string }]);
  expect((await chat.client.load(id)).history[1]).toEqual({ kind: 'step', tool: 'run_command', target: command, status: 'stopped', interrupted: true });
  expect(window.control.approvals.of(id)).toBeNull();
  expect(await timesRun(folder)).toBe(0);
  expect((await readdir(window.storage)).filter((name) => name.startsWith('handled-calls.damaged-'))).toHaveLength(1);
}, 20_000);

test('a damaged record that was set aside more than 30 days ago is deleted when VS Code starts, because it may hold command output and file text', async () => {
  const { openWindow } = await openServerAndFolder({ reply: [{ write: 'Hello.' }] }, {});
  const window = await openWindow();
  await mkdir(window.storage, { recursive: true });
  const DAY = 24 * 60 * 60 * 1000;
  const setAside = async (name: string, daysAgo: number) => {
    const file = join(window.storage, name);
    await writeFile(file, '{"version":1,"calls":[{"result":{"text":"secret output"');
    const at = new Date(Date.now() - daysAgo * DAY);
    await utimes(file, at, at);
  };
  await setAside('handled-calls.damaged-old.json', 31);
  await setAside('handled-calls.damaged-recent.json', 29);
  await writeFile(join(window.storage, 'handled-calls.damaged-notes.txt'), 'Not one of SidePiper\'s.');
  await utimes(join(window.storage, 'handled-calls.damaged-notes.txt'), new Date(Date.now() - 40 * DAY), new Date(Date.now() - 40 * DAY));

  await window.restart();

  expect((await readdir(window.storage)).filter((name) => name.startsWith('handled-calls.damaged-')).sort()).toEqual([
    'handled-calls.damaged-notes.txt',
    'handled-calls.damaged-recent.json',
  ]);
}, 20_000);

test('two windows on the same folder each carry out only the calls of their own conversations, once, also after both start again', async () => {
  const command = nodeRuns('mark.cjs');
  const { chat, folder, openWindow } = await openServerAndFolder({ reply: [{ call: { tool: 'run_command', args: { command } } }, { write: 'Done.' }] }, { 'mark.cjs': MARK });
  const one = await openWindow('project-one');
  const two = await openWindow('project-two');
  const first = await one.start();
  const second = await two.start();
  await one.say(first, 'Run it');
  await two.say(second, 'Run it');
  await until(() => one.control.approvals.of(first) !== null && two.control.approvals.of(second) !== null);

  expect(one.control.approvals.of(second)).toBeNull();
  expect(two.control.approvals.of(first)).toBeNull();
  await one.answer(first, true);
  await two.answer(second, true);
  await until(async () => (await chat.claude.received()).length === 2);
  await one.restart();
  await two.restart();
  await settle();

  expect((await chat.claude.received()).map(({ sessionId }) => sessionId).sort()).toEqual([first, second].sort());
  expect(await timesRun(folder)).toBe(2);
}, 20_000);

test('neither the files nor what a command printed reach a log', async () => {
  const printed = captureOutput();
  const command = nodeRuns('mark.cjs');
  const edit = { call: { tool: 'edit_file', args: { path: 'notes.txt', old_text: 'albatross', new_text: 'pelican' } } };
  const { chat, relay, folder, openWindow } = await openServerAndFolder(
    { reply: [{ call: { tool: 'run_command', args: { command } } }, edit, { write: 'Done.' }] },
    { 'mark.cjs': `${MARK}\nconsole.log('The command saw cormorant.');`, 'notes.txt': 'albatross' },
  );
  const window = await openWindow();
  const id = await window.start();
  await window.say(id, 'Do both');
  const lost = relay.lose(requestTo('POST', '/v1/tool-results'), 'there');
  await window.answer(id, true);
  await lost;
  await window.restart();
  await chat.client.ended(id);

  expect(await readFile(join(folder, 'notes.txt'), 'utf8')).toBe('pelican');
  expect((await chat.claude.received()).map(({ text }) => text).join()).toContain('cormorant');
  for (const word of ['albatross', 'pelican', 'cormorant']) expect(printed()).not.toContain(word);
}, 20_000);

test.runIf(process.platform === 'win32')('on Windows, a command and an edit are carried out also if a virus scanner holds the records of them for a moment', async () => {
  const { server, control, around, folder } = await openCalls({ 'mark.cjs': MARK, 'notes.txt': 'old' });
  const conversation = server.conversation([], { mode: 'code', status: 'working', updated: 100 });
  control.requests.begin(conversation.id);
  const answerTo = async (call: Pick<ToolCallEvent, 'tool' | 'args'>) => {
    server.push({ type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), ...call });
    if (call.tool === 'run_command') {
      await until(() => control.approvals.of(conversation.id) !== null);
      control.approvals.answer(control.approvals.of(conversation.id)?.id ?? '', true);
    }
    const result = await server.next('POST', '/v1/tool-results');
    result.answer(200, {});
    return result.body;
  };
  const command = { tool: 'run_command', args: { command: nodeRuns('mark.cjs') } } as const;
  const write = (text: string) => ({ tool: 'write_file', args: { path: 'notes.txt', content: text } }) as const;
  await answerTo({ tool: 'read_file', args: { path: 'notes.txt' } });
  await answerTo(command);
  await answerTo(write('new'));
  const records = (await readdir(around, { recursive: true })).filter((name) => /(handled-calls|record)\.json$/.test(name));
  expect(records).toHaveLength(2);

  /** Reading a file is enough: Windows doesn't let another one take its place meanwhile. */
  const whileHeld = async (record: string, call: Pick<ToolCallEvent, 'tool' | 'args'>) => {
    const held = await open(join(around, records.find((name) => name.endsWith(record)) ?? never()));
    const answer = answerTo(call);
    await settle();
    await settle();
    await held.close();
    return answer;
  };
  expect(await whileHeld('handled-calls.json', command)).toMatchObject({ isError: false });
  expect(await whileHeld('record.json', write('newer'))).toMatchObject({ isError: false });
  expect(await timesRun(folder)).toBe(2);
  expect(await readFile(join(folder, 'notes.txt'), 'utf8')).toBe('newer');
}, 20_000);

test('a call that a server offers again is not carried out a second time for 30 days, and is forgotten after that', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const DAY = 24 * 60 * 60 * 1000;
  const { server, control, restart, folder } = await openCalls({ 'mark.cjs': MARK });
  const conversation = server.conversation([], { mode: 'code', status: 'working', updated: 100 });
  control.requests.begin(conversation.id);
  const call = { type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), tool: 'run_command', args: { command: nodeRuns('mark.cjs') } } as const;
  const allow = async (window: ToolCallControl) => {
    await until(() => window.approvals.of(conversation.id) !== null);
    window.approvals.answer(window.approvals.of(conversation.id)?.id ?? '', true);
  };
  server.push(call);
  await allow(control);
  (await server.next('POST', '/v1/tool-results')).answer(200, {});

  vi.setSystemTime(Date.now() + 29 * DAY);
  const later = await restart();
  server.push(call);
  const reading = read(conversation.id, 'mark.cjs');
  server.push(reading);
  const next = await server.next('POST', '/v1/tool-results');
  expect(next.body).toMatchObject({ callId: reading.callId });
  next.answer(200, {});
  expect(later.approvals.of(conversation.id)).toBeNull();

  vi.setSystemTime(Date.now() + 2 * DAY);
  const muchLater = await restart();
  server.push(call);
  await allow(muchLater);
  expect((await server.next('POST', '/v1/tool-results')).body).toMatchObject({ callId: call.callId, isError: false });
  expect(await timesRun(folder)).toBe(2);
}, 20_000);
