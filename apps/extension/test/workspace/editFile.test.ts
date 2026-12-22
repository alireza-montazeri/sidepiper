import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openProject, type Files } from './support/project';

const utf16 = (text: string) => Buffer.from(`\uFEFF${text}`, 'utf16le');

/** A project in which Claude replaces one text by another. */
async function edited(files: Files, args: { path?: string; old_text: string; new_text: string; replace_all?: boolean }) {
  const project = await openProject(files);
  const outcome = await project.tools.run({ tool: 'edit_file', args: { path: 'a.txt', ...args } });
  return { ...project, outcome, now: await readFile(join(project.folder, args.path ?? 'a.txt')) };
}

test('changes one place, keeps the original for undo, and says what it did', async () => {
  const { outcome, now, changes, conversation, folder } = await edited({ 'a.txt': 'width: 1px;\ncolor: red;\n' }, { old_text: 'red', new_text: 'blue' });

  expect(outcome).toEqual({ text: 'Changed a.txt.', isError: false, outcome: 'changed' });
  expect(now.toString()).toBe('width: 1px;\ncolor: blue;\n');
  expect(changes.list(conversation)).toEqual([{ path: 'a.txt', kind: 'changed', lines: { added: 1, removed: 1 }, problem: null }]);
  expect(Buffer.from((await changes.original(conversation, { root: folder, path: 'a.txt' })) ?? '').toString()).toBe('width: 1px;\ncolor: red;\n');
});

test.each([
  ['Windows line endings', 'a\r\nb\r\nc\r\n', 'a\nb', 'a\nnew\nb', 'a\r\nnew\r\nb\r\nc\r\n'],
  ['mixed line endings, of which only the new line gets one', 'a\nb\r\nc\nd\r\n', 'b\nc', 'b\nnew\nc', 'a\nb\r\nnew\r\nc\nd\r\n'],
  ['old Mac line endings', 'a\rb\r', 'a\nb', 'a\nnew\nb', 'a\rnew\rb\r'],
  ['a line that is removed', 'a\r\nb\r\nc', 'a\nb\n', 'a\n', 'a\r\nc'],
  ['no line ending at the end', 'a\nb', 'b', 'c', 'a\nc'],
  ['Windows line endings in what Claude sends', 'a\nb\n', 'a\r\nb', 'a\r\nc', 'a\nc\n'],
  ['a $ and other signs with a meaning', 'cost: $1 .*', '$1 .*', "$& $' $$", "cost: $& $' $$"],
  ['a marker at the start', '\uFEFFa\r\nb', 'b', 'c', '\uFEFFa\r\nc'],
  ['letters of any language and emojis', 'سلام دنیا 👋🏽\n', 'دنیا 👋🏽', 'جهان 🌍', 'سلام جهان 🌍\n'],
])('leaves every other byte as it was: %s', async (_, before, old_text, new_text, after) => {
  const { outcome, now } = await edited({ 'a.txt': before }, { old_text, new_text });

  expect(outcome).toMatchObject({ isError: false });
  expect(now).toEqual(Buffer.from(after));
});

test('a UTF-16 file from Windows stays one', async () => {
  const { now } = await edited({ 'a.txt': utf16('één\r\ntwee') }, { old_text: 'twee', new_text: 'drie €' });

  expect(now).toEqual(utf16('één\r\ndrie €'));
});

test.each([
  ['no match', 'one\n', { old_text: 'two', new_text: 'three' }, /isn't in a\.txt.*read.*again.*exactly/is],
  ['several matches, also over different line endings', 'x\ny\r\nx\r\ny\n', { old_text: 'x\ny', new_text: 'z' }, /2 times.*more of the text around.*replace_all/is],
  ['the same text', 'one\n', { old_text: 'one', new_text: 'one' }, /the same/i],
  ['nothing to look for', 'one\n', { old_text: '', new_text: 'two' }, /old_text/],
  ['a character that no text file has', 'one\n', { old_text: 'one', new_text: 'a\0b' }, /can't be saved/i],
])('%s changes nothing, and tells Claude how to go on', async (_, before, args, advice) => {
  const { outcome, now, changes, conversation } = await edited({ 'a.txt': before }, args);

  expect(outcome).toEqual({ text: expect.stringMatching(advice) as string, isError: true });
  expect(now.toString()).toBe(before);
  expect(changes.list(conversation)).toEqual([]);
});

test('replace_all replaces every place, each with its own line endings', async () => {
  const { outcome, now } = await edited({ 'a.txt': 'x\ny\r\nx\r\ny\nxy' }, { old_text: 'x\ny', new_text: 'x\nz', replace_all: true });

  expect(outcome.text).toBe('Changed a.txt in 2 places.');
  expect(now.toString()).toBe('x\nz\r\nx\r\nz\nxy');
});

test('replace_all that would make a file far larger than 5 MB is refused at once, without asking, and changes nothing', async () => {
  // Five million places, each to become a thousand characters: billions in all, if SidePiper built them before measuring.
  const before = 'a'.repeat(5_000_000);
  const { outcome, now, changes, conversation } = await edited({ 'a.txt': before }, { old_text: 'a', new_text: 'b\n'.repeat(500), replace_all: true });

  expect(outcome).toEqual({ text: expect.stringMatching(/a\.txt would be larger than 5 MB.*nothing was changed.*fewer places/is) as string, isError: true });
  expect(now.toString()).toBe(before);
  expect(changes.list(conversation)).toEqual([]);
});

test('a file that doesn\'t exist is refused, with what to use instead', async () => {
  const { tools } = await openProject({ 'b.txt': '' });

  expect(await tools.run({ tool: 'edit_file', args: { path: 'a.txt', old_text: 'a', new_text: 'b' } })).toEqual({
    text: expect.stringMatching(/"a\.txt" doesn't exist.*list_files/) as string,
    isError: true,
  });
});

// 50 rounds of real file work take about a second alone, but can take more than the usual 5 seconds on a busy computer.
test('two conversations that edit one file at the same moment both keep their edit', async () => {
  const { tools, folder } = await openProject({ 'a.txt': '' });
  for (let round = 0; round < 50; round += 1) {
    await writeFile(join(folder, 'a.txt'), 'one two');
    const edit = (old_text: string, new_text: string) =>
      tools.run({ tool: 'edit_file', args: { path: 'a.txt', old_text, new_text }, sessionId: randomUUID() });
    expect(await Promise.all([edit('one', '1'), edit('two', '2')])).toMatchObject([{ isError: false }, { isError: false }]);
    expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('1 2');
  }
}, 30_000);

test('a call that made its change before VS Code restarted is not carried out again', async () => {
  const { tools, folder } = await openProject({ 'a.txt': '1px' });
  const call = { tool: 'edit_file', args: { path: 'a.txt', old_text: '1', new_text: '11' }, callId: randomUUID() };
  await tools.run(call);

  expect(await tools.run(call)).toEqual({ text: expect.stringMatching(/already/i) as string, isError: false, outcome: 'changed' });

  expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('11px');
});
