// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HistoryItem, ToolCallEvent, ToolResult } from '@sidepiper/protocol';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { isSlowMachine, settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { tell } from '../../panel/host';
import { addFiles, temporaryFolder, type Files } from '../workspace/support/project';
import { shownEntries, untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const card = () => screen.queryByRole('region', { name: /^Claude wants/ });
const list = () => screen.queryByRole('region', { name: /^Files Claude changed/ });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** Longer than a card needs before it takes an answer. */
const read = () => new Promise((resolve) => setTimeout(resolve, 600));

/** A Code conversation in which the user has asked for something, on a project with these files. */
async function working(files: Files, history: readonly HistoryItem[] = [{ kind: 'user', text: 'Hello' }]) {
  const user = userEvent.setup();
  const folder = await temporaryFolder();
  await addFiles(folder, files);
  const server = await startScriptedServer();
  const conversation = server.conversation(history, { mode: 'code' });
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder }, rememberedCode: conversation.id });
  const panel = render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  const ask = async (text: string) => {
    await user.type(messageBox(), `${text}{Enter}`);
    const sent = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
    conversation.begin(text);
    sent.answer(200, { session: conversation.summary });
    await until(() => messageBox().value === '');
  };
  /** Claude uses a tool. Returns once SidePiper has the call. */
  const call = (tool: string, args: object): ToolCallEvent => {
    const event = { type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), tool, args } as const;
    server.push(event);
    return event;
  };
  const result = async () => {
    const sent = await server.next('POST', '/v1/tool-results');
    sent.answer(200, {});
    return sent.body as ToolResult;
  };
  const use = (tool: string, args: object) => {
    call(tool, args);
    return result();
  };
  const finish = async () => {
    conversation.write('Done.');
    conversation.end();
    await until(() => screen.queryByText('Done.') !== null);
  };
  await ask('Go on.');
  return { user, folder, server, conversation, running, panel, ask, call, result, use, finish };
}

test('a question shows in the conversation, is announced once, and leaves the keyboard where it was', async () => {
  const { user, call, result, folder, running } = await working({ 'old.txt': 'one\ntwo\n' });
  await user.type(messageBox(), 'And then');
  call('delete_file', { path: 'old.txt' });
  await until(() => card() !== null);

  expect(document.activeElement).toBe(messageBox());
  expect(screen.getByRole('status', { name: 'Question' }).textContent).toMatch(/^Claude wants to delete a file: old\.txt.*Allow/);
  expect(screen.getByText('Claude waits for your answer.')).toBeDefined();
  await user.keyboard(' some more');
  expect(messageBox().value).toBe('And then some more');
  await user.click(button('View change'));
  await until(() => running.views.length === 1);
  expect(running.views).toEqual([{ path: 'old.txt', before: Buffer.from('one\ntwo\n'), after: null, isText: true }]);

  await read();
  await user.click(button('Allow'));
  expect(await result()).toMatchObject({ text: 'Deleted old.txt.', outcome: 'deleted' });
  await until(() => card() === null);
  expect(await readdir(folder)).toEqual([]);
  expect(document.activeElement, 'not nowhere').toBe(messageBox());
  expect(screen.getByRole('status', { name: 'Question' }).textContent).toBe('');
});

test("after Don't allow, nothing is changed and Claude is told", async () => {
  const { user, call, result, folder } = await working({ 'old.txt': 'one' });
  call('delete_file', { path: 'old.txt' });
  await until(() => card() !== null);

  await read();
  await user.click(button("Don't allow"));

  expect(await result()).toMatchObject({ isError: true, outcome: 'declined' });
  expect(await readdir(folder)).toEqual(['old.txt']);
  expect(list()).toBeNull();
});

test('a question is still there after the panel was hidden, and goes when it is withdrawn', async () => {
  const { call, panel, server } = await working({ 'old.txt': 'one' });
  const { sessionId, callId } = call('delete_file', { path: 'old.txt' });
  await until(() => card() !== null);

  panel.unmount();
  render(<Conversation mode="code" />);
  await until(() => card() !== null);
  server.push({ type: 'tool_cancel', sessionId, callId });

  await until(() => card() === null);
});

test('a question goes at once when the user stops Claude, also if the server says nothing', async () => {
  const { user, call } = await working({ 'old.txt': 'one' });
  call('delete_file', { path: 'old.txt' });
  await until(() => card() !== null);

  await user.click(button('Stop'));

  await until(() => card() === null);
});

test('a question in another conversation shows in the list, and in the conversation itself', async () => {
  const { user, call } = await working({ 'old.txt': 'one' });
  call('delete_file', { path: 'old.txt' });
  await until(() => card() !== null);
  await user.click(button('New conversation'));
  await until(() => card() === null);

  await user.click(button('Conversations'));
  await user.click(await screen.findByRole('button', { name: /^Hello.*Waiting for your answer/ }));

  await until(() => card() !== null);
});

const step = (tool: string, target: string, status: 'running' | 'done' | 'failed' | 'stopped', outcome?: 'created' | 'changed' | 'deleted' | 'declined'): HistoryItem => ({
  kind: 'step', tool, target, status, ...(outcome && { outcome }),
});

test('steps say what became of a file', async () => {
  const server = await startScriptedServer();
  const conversation = server.conversation([
    step('write_file', 'a.txt', 'done', 'created'), step('write_file', 'a.txt', 'done', 'changed'), step('write_file', 'a.txt', 'done'), step('write_file', 'a.txt', 'failed'),
    step('edit_file', 'a.txt', 'done', 'changed'), step('edit_file', 'a.txt', 'failed', 'declined'), step('edit_file', 'a.txt', 'stopped'),
    step('delete_file', 'a.txt', 'done', 'deleted'), step('delete_file', 'a.txt', 'failed', 'declined'), step('delete_file', 'a.txt', 'failed'), step('edit_file', 'a.txt', 'running'),
  ], { mode: 'code' });
  await openSidePiper(server, { folder: { status: 'ready', path: await temporaryFolder() }, rememberedCode: conversation.id });
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await until(() => screen.queryByText('Created a.txt') !== null);

  expect([...screen.getByRole('region', { name: 'Conversation' }).children].map(({ textContent }) => textContent)).toEqual([
    'Created a.txt', 'Changed a.txt', 'Nothing to change in a.txt', "Couldn't write a.txt",
    'Changed a.txt', "You didn't allow changing a.txt", 'Stopped changing a.txt',
    'Deleted a.txt', "You didn't allow deleting a.txt", "Couldn't delete a.txt", 'Changing a.txt…',
  ]);
  expect(shownEntries()).toEqual([]);
});

/** Claude has changed one file of each kind, and is done. */
async function withChanges() {
  const opened = await working({ 'index.html': 'a\nb\nc\n', 'old.txt': 'x\ny\n', 'photo.png': PICTURE, 'unix.txt': 'a\n' });
  const { use, call, result, user } = opened;
  await use('edit_file', { path: 'index.html', old_text: 'b', new_text: 'B\nB2' });
  await use('write_file', { path: 'new/page.html', content: '<h1>\n' });
  for (const path of ['old.txt', 'photo.png']) {
    call('delete_file', { path });
    await until(() => card() !== null);
    await read();
    await user.click(button('Allow'));
    await result();
    await until(() => card() === null);
  }
  return opened;
}

/** What each line of the list says. */
const listedFiles = () => within(list() ?? document.body).queryAllByRole('listitem').map(({ textContent }) => textContent);

test('the list shows each file, what became of it, and how many lines, and opens the before-and-after view', async () => {
  const { user, running, folder } = await withChanges();

  expect(listedFiles()).toEqual([
    'index.htmlChanged, 2 lines added, 1 line removed',
    'new/page.htmlNew, 1 line',
    'old.txtDeleted, 2 lines',
    "photo.pngDeleted, isn't text",
  ]);

  for (const [index, file] of [/^index\.html/, /^new\/page\.html/, /^photo\.png/].entries()) {
    await user.click(button(file));
    await until(() => running.views.length === index + 1);
  }
  expect(running.views).toEqual([
    { path: 'index.html', before: Buffer.from('a\nb\nc\n'), after: { root: folder }, isText: true },
    { path: 'new/page.html', before: null, after: { root: folder }, isText: true },
    // VS Code can't compare a picture with nothing, so it shows the picture alone.
    { path: 'photo.png', before: Buffer.from(PICTURE), after: null, isText: false },
  ]);
});

test('without changes there is no list', async () => {
  const { finish, use } = await working({ 'a.txt': 'one' });
  await use('read_file', { path: 'a.txt' });
  await finish();

  expect(list()).toBeNull();
});

test('nothing can be undone while Claude works, and the screen says what to do first', async () => {
  const { user, running, finish, conversation } = await withChanges();
  const undo = button('Undo all');

  expect(undo.getAttribute('aria-disabled')).toBe('true');
  expect(document.getElementById(undo.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/stop Claude first, or wait until it has finished/i);
  await user.click(undo);
  // As from a panel that hasn't heard yet that Claude works.
  tell({ type: 'undoAll', conversationId: conversation.id });
  await settle();
  expect(running.choices).toEqual([]);

  await finish();
  await until(() => button('Undo all').getAttribute('aria-disabled') === 'false');
});

test('undo asks first, brings everything back, and says so', async () => {
  const { user, running, finish, folder } = await withChanges();
  await finish();

  await user.click(button('Undo all'));
  await until(() => running.choices.length === 1);
  expect(running.choices[0]).toEqual({
    message: 'Undo what Claude changed in this conversation?',
    detail: expect.stringMatching(/exactly how they were.*created are deleted/is) as string,
    actions: ['Undo all'],
  });
  await settle();
  expect(listedFiles(), 'cancelled').toHaveLength(4);

  running.choice = 'Undo all';
  await user.click(button('Undo all'));
  await until(() => screen.queryByText(/^Undone\. 4 files are as before/) !== null);
  expect(listedFiles()).toEqual([]);
  expect((await readdir(folder)).sort()).toEqual(['index.html', 'old.txt', 'photo.png', 'unix.txt']);
  expect(await readFile(join(folder, 'index.html'), 'utf8')).toBe('a\nb\nc\n');
});

test('undo names files that someone else changed or is typing in. What can\'t be undone stays in the list with the reason', async () => {
  const { user, running, finish, folder } = await withChanges();
  await finish();
  await writeFile(join(folder, 'index.html'), 'by the user');
  running.unsaved.push(join(folder, 'new', 'page.html'));
  running.choice = 'Undo the rest';

  await user.click(button('Undo all'));
  await until(() => running.choices.length === 1);
  expect(running.choices[0]).toMatchObject({
    detail: expect.stringMatching(/also changed index\.html.*lost for good.*new\/page\.html has changes that aren't saved/is) as string,
    actions: ['Undo the rest', 'Undo everything'],
  });

  await until(() => screen.queryByText(/^2 files undone\. 2 files couldn't be\./) !== null);
  expect(listedFiles()).toEqual([
    expect.stringMatching(/^index\.html.*also changed by you or another program/) as string,
    expect.stringMatching(/^new\/page\.html.*aren't saved/) as string,
  ]);
  expect(await readFile(join(folder, 'index.html'), 'utf8')).toBe('by the user');

  running.unsaved.length = 0;
  running.choice = 'Undo everything';
  await user.click(button('Undo all'));
  await until(() => screen.queryByText(/^Undone\. 2 files/) !== null);
  expect(await readFile(join(folder, 'index.html'), 'utf8')).toBe('a\nb\nc\n');
});

test('undo names each other conversation that changed the same file, and says whether its changes are lost or stay', async () => {
  const user = userEvent.setup();
  const folder = await temporaryFolder();
  await addFiles(folder, { 'index.html': 'one\n' });
  const server = await startScriptedServer();
  const menu = server.conversation([{ kind: 'user', text: 'Plan the menu' }], { mode: 'code', title: 'Plan the menu', status: 'working', created: 1 });
  const footer = server.conversation([{ kind: 'user', text: 'Fix the footer' }], { mode: 'code', title: 'Fix the footer', status: 'working', created: 2 });
  const running = await openSidePiper(server, { folder: { status: 'ready', path: folder }, rememberedCode: menu.id, asked: [menu.id, footer.id] });
  render(<Conversation mode="code" />);
  await server.answerLoad(menu);
  await untilSame(menu);
  for (const [conversation, from, to] of [[menu, 'one', 'two'], [footer, 'two', 'three']] as const) {
    server.push({ type: 'tool_call', sessionId: conversation.id, callId: randomUUID(), tool: 'edit_file', args: { path: 'index.html', old_text: from, new_text: to } });
    const result = await server.next('POST', '/v1/tool-results');
    expect(result.body).toMatchObject({ outcome: 'changed' });
    result.answer(200, {});
  }
  for (const conversation of [menu, footer]) conversation.end();
  const undoReady = () => {
    const undo = screen.queryByRole('button', { name: 'Undo all' });
    return undo !== null && undo.getAttribute('aria-disabled') !== 'true';
  };
  await until(undoReady);

  await user.click(button('Undo all'));
  await until(() => running.choices.length === 1);
  expect(running.choices[0]).toMatchObject({
    detail: expect.stringContaining('The conversation "Fix the footer" also changed index.html after this one did. If you undo it too, those changes are lost for good.') as string,
    actions: ['Undo everything'],
  });
  expect(running.choices[0]?.detail).not.toMatch(/you or another program/i);

  running.sidePiper.receive({ type: 'openTask', id: footer.id });
  await server.answerLoad(footer);
  await untilSame(footer);
  await until(undoReady);
  await user.click(button('Undo all'));
  await until(() => running.choices.length === 2);
  expect(running.choices[1]).toMatchObject({
    detail: expect.stringContaining('The conversation "Plan the menu" changed index.html before this one did. Those changes stay.') as string,
    actions: ['Undo all'],
  });
});

test('Keep all empties the list and changes no file, and the changes are still there after a restart until then', async () => {
  const { user, running, finish, folder, server, conversation, panel } = await withChanges();
  await finish();
  panel.unmount();
  await running.restart();
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await until(() => listedFiles().length === 4);

  await user.click(button('Keep all'));

  await until(() => list() === null);
  expect(await readFile(join(folder, 'index.html'), 'utf8')).toBe('a\nB\nB2\nc\n');
  expect(await readdir(running.kept.storage)).toEqual([]);
  expect(document.activeElement, 'not nowhere').toBe(messageBox());
});

test('the question before deleting a conversation says that its changes can no longer be undone, and then they can\'t', async () => {
  const { user, running, finish, server, conversation, folder } = await withChanges();
  await finish();

  await user.click(button('Conversations'));
  await user.click(await screen.findByRole('button', { name: 'Delete "Hello"' }));
  const deleting = await server.next('DELETE', `/v1/sessions/${conversation.id}`);
  expect(running.asked[0]?.detail).toMatch(/files of your project stay as they are now.*can no longer undo/is);
  expect(await readdir(running.kept.storage), 'until it is deleted').toHaveLength(1);
  conversation.delete();
  deleting.answer(200, {});

  await until(async () => (await readdir(running.kept.storage)).length === 0);
  expect(await readdir(folder)).toContain('new');
});

test('if only the server says that the conversation is gone, its changes can still be undone', async () => {
  const { user, running, folder, conversation } = await withChanges();
  running.choice = 'Undo all';

  conversation.delete();

  await until(() => screen.queryByRole('region', { name: /^Files Claude changed in a conversation that is no longer on this server/ }) !== null);
  expect(listedFiles()).toHaveLength(4);
  await user.click(button('Undo all'));
  await until(() => screen.queryByText(/^Undone\. 4 files/) !== null);
  expect(await readFile(join(folder, 'index.html'), 'utf8')).toBe('a\nb\nc\n');
});

test('if the notes about earlier changes are damaged, the user is told, and can put that aside', async () => {
  const { user, running, finish, server, conversation, panel } = await withChanges();
  await finish();
  await writeFile(join(running.kept.storage, conversation.id, 'record.json'), 'damaged');
  panel.unmount();
  await running.restart();
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);

  await until(() => list() !== null);
  expect(list()?.textContent).toMatch(/earlier changes.*damaged.*can't be undone.*files are as Claude left them.*Git or a backup/is);
  expect(screen.queryByRole('button', { name: 'Undo all' }), 'there is nothing to undo').toBeNull();

  await user.click(button('Keep all'));
  await until(() => list() === null);
});

test('the list can be folded away, and stays so after the panel was hidden', async () => {
  const { user, panel } = await withChanges();

  await user.click(button(/^Files Claude changed/));
  expect(listedFiles()).toEqual([]);
  panel.unmount();
  render(<Conversation mode="code" />);
  await until(() => list() !== null);

  expect(button(/^Files Claude changed/).getAttribute('aria-expanded')).toBe('false');
  expect(button(/^Files Claude changed/).textContent).toMatch(/4/);
  expect(fakeVsCode.told.filter(({ type }) => type === 'undoAll' || type === 'keepAll')).toEqual([]);
});

test('hundreds of changed files, some of them large, are listed without a long wait', async () => {
  const large = 'line\n'.repeat(200_000);
  const { use } = await working({ 'large.txt': large });
  await use('edit_file', { path: 'large.txt', old_text: 'line', new_text: 'other', replace_all: true });
  const started = performance.now();
  for (let index = 0; index < 200; index += 1) await use('write_file', { path: `page-${String(index)}.html`, content: '' });

  await until(() => listedFiles().length === 201);

  expect(performance.now() - started).toBeLessThan(isSlowMachine ? 45_000 : 15_000);
  expect(listedFiles()[0]).toBe('large.txtChanged, 200,000 lines added, 200,000 lines removed');
}, 30_000);

const accept = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Accept changes' });

test('Manual accept asks before the next change while Claude works, and Auto accept lets the one after it apply at once', async () => {
  const { user, folder, running, call, result, use } = await working({});
  expect(accept().value, 'as it is when nothing was chosen').toBe('auto');
  expect(await use('write_file', { path: 'a.txt', content: 'one' })).toMatchObject({ outcome: 'created' });

  await user.selectOptions(accept(), 'manual');
  await until(() => accept().value === 'manual');
  expect(running.asksAlways).toBe(true);
  call('write_file', { path: 'b.txt', content: 'two' });
  await until(() => card() !== null);
  expect(card()?.textContent, 'it names the choice as the message box does').toContain('You chose Manual accept');
  expect(await readdir(folder)).toEqual(['a.txt']);

  await user.selectOptions(accept(), 'auto');
  await until(() => accept().value === 'auto');
  await settle();
  expect(card(), 'a choice for later is no answer to an open question').not.toBeNull();
  expect(await readdir(folder)).toEqual(['a.txt']);
  await read();
  await user.click(button('Allow'));
  expect(await result()).toMatchObject({ outcome: 'created' });
  expect(await use('write_file', { path: 'c.txt', content: 'three' })).toMatchObject({ outcome: 'created' });
  expect(await readdir(folder)).toEqual(['a.txt', 'b.txt', 'c.txt']);
});

test('with Auto accept, commands, deleting and files that can make something run still ask', async () => {
  const { user, folder, running, call, result } = await working({ 'old.txt': 'one' });
  running.asksAlways = true;
  await until(() => accept().value === 'manual');
  await user.selectOptions(accept(), 'auto');
  await until(() => accept().value === 'auto');

  for (const [tool, args] of [
    ['run_command', { command: 'echo hello' }],
    ['delete_file', { path: 'old.txt' }],
    ['write_file', { path: '.vscode/tasks.json', content: '{}' }],
  ] as const) {
    call(tool, args);
    await until(() => card() !== null);
    await read();
    await user.click(button("Don't allow"));
    expect(await result(), tool).toMatchObject({ isError: true, outcome: 'declined' });
    await until(() => card() === null);
  }
  expect(await readdir(folder)).toEqual(['old.txt']);
});

test('the box shows what counts when the setting changes in VS Code, and when VS Code cannot save a choice', async () => {
  const { user, running } = await working({});
  running.asksAlways = true;
  await until(() => accept().value === 'manual');

  running.savesSettings = false;
  await user.selectOptions(accept(), 'auto');
  await until(() => running.helped.includes('cantSaveSetting'));
  await settle();
  expect(accept().value).toBe('manual');
});

test('before the first message, the Code tab says what the choice means', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  await openSidePiper(server, { folder: { status: 'ready', path: await temporaryFolder() } });
  render(<Conversation mode="code" />);
  await until(() => screen.queryByText(/Changes apply at once.*asks before anything risky/) !== null);

  await user.selectOptions(accept(), 'manual');
  await until(() => screen.queryByText(/asks before every change and every command/) !== null);
  expect(screen.queryByText(/apply at once, and/)).toBeNull();
});

test('Chat has nothing to accept, because Claude has no files there', async () => {
  const server = await startScriptedServer();
  await openSidePiper(server);
  render(<Conversation />);
  await until(() => screen.queryByRole('combobox', { name: 'Model' }) !== null);

  expect(screen.queryByRole('combobox', { name: 'Accept changes' })).toBeNull();
});
