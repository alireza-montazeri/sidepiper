import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { Changes } from '../../src/workspace/changes';
import { change, contentsOf, openChanges } from './support/changes';
import { isRoot, linkFolder, openProject } from './support/project';

const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x00]);
const saved = () => false;

/** What contentsOf says of a folder with these files. */
async function contentsOfFiles(files: Record<string, string>): Promise<Record<string, string>> {
  const { root } = await openChanges(files);
  return contentsOf(root);
}

test('undo brings back the exact project from before: changed, created and deleted files, and folders', async () => {
  const { changes, root, storage, conversation } = await openChanges({
    'index.html': '\uFEFFone\r\ntwo\n', 'old/notes.txt': 'notes', 'old/photo.png': PICTURE, 'kept.txt': 'kept', 'odd name é.txt': 'one',
  });
  await writeFile(join(root, '__proto__'), 'one');
  const before = await contentsOf(root);
  const make = (path: string, after: string | null, newFolders: string[] = []) => change(changes, { root, conversation, path, after, newFolders });
  await make('index.html', 'three');
  await make('index.html', 'four');
  await make('old/notes.txt', null);
  await make('old/photo.png', null);
  await make('__proto__', 'two');
  await make('odd name é.txt', 'two');
  await make('new/deep/page.html', 'x', ['new', 'new/deep']);
  await make('new/page.html', 'x');
  await make('old/notes.txt', 'written again');

  // As after a restart of VS Code.
  const again = await Changes.open(storage);
  expect(again.list(conversation)).toHaveLength(7);
  await again.undo(conversation, { hasUnsavedChanges: saved });

  expect(await contentsOf(root)).toEqual(before);
  expect(again.list(conversation)).toEqual([]);
  expect(again.conversations).toEqual([]);
  expect(await readdir(storage)).toEqual([]);
});

test.skipIf(process.platform === 'win32')('a deleted script comes back with the permission to run it', async () => {
  const { changes, root, conversation } = await openChanges({ 'build.sh': 'one' });
  await chmod(join(root, 'build.sh'), 0o754);
  await change(changes, { root, conversation, path: 'build.sh', after: null });

  await changes.undo(conversation, { hasUnsavedChanges: saved });

  expect((await stat(join(root, 'build.sh'))).mode & 0o777).toBe(0o754);
});

/** Files that Claude changed, of which someone else changed some too. */
async function changedByBoth() {
  const names = ['a-untouched.txt', 'b-between.txt', 'c-after.txt', 'd-deleted.txt', 'e-unsaved.txt', 'f-restored.txt'];
  const opened = await openChanges(Object.fromEntries(names.map((name) => [name, 'original'])));
  const { changes, root, conversation } = opened;
  const byClaude = (path: string, after = 'by Claude') => change(changes, { root, conversation, path, after });
  for (const name of names) await byClaude(name);
  await writeFile(join(root, 'b-between.txt'), 'by the user');
  await byClaude('b-between.txt', 'by Claude again');
  await writeFile(join(root, 'c-after.txt'), 'by the user');
  await rm(join(root, 'd-deleted.txt'));
  await writeFile(join(root, 'f-restored.txt'), 'original');
  const hasUnsavedChanges = (file: string) => file === join(root, 'e-unsaved.txt');
  const contents = () => Promise.all(names.map((name) => readFile(join(root, name), 'utf8').catch(() => null)));
  return { ...opened, hasUnsavedChanges, contents };
}

test('before an undo, it is clear which files someone else changed during or after Claude\'s work, or is still typing in', async () => {
  const { changes, conversation, hasUnsavedChanges, contents } = await changedByBoth();
  const before = await contents();

  const { changed, unsaved } = await changes.reviewUndo(conversation, { hasUnsavedChanges });

  expect(changed.map(({ path }) => path)).toEqual(['b-between.txt', 'c-after.txt', 'd-deleted.txt']);
  expect(unsaved).toEqual(['e-unsaved.txt']);
  expect(await contents(), 'looking changes nothing').toEqual(before);
});

test('undo leaves those files as they are unless the user wants them undone too, and names each with what to do', async () => {
  const { changes, conversation, hasUnsavedChanges, contents } = await changedByBoth();

  await changes.undo(conversation, { hasUnsavedChanges });

  expect(await contents()).toEqual(['original', 'by Claude again', 'by the user', null, 'by Claude', 'original']);
  const alsoChanged = expect.stringMatching(/also changed by you or another program.*undo again/is) as string;
  expect(changes.list(conversation).map(({ path, problem }) => ({ path, problem }))).toEqual([
    { path: 'b-between.txt', problem: alsoChanged },
    { path: 'c-after.txt', problem: alsoChanged },
    { path: 'd-deleted.txt', problem: alsoChanged },
    { path: 'e-unsaved.txt', problem: expect.stringMatching(/aren't saved.*save.*undo again/is) as string },
  ]);
});

test('undo of everything takes back those files too, but not one that changed again since the user was asked, nor one with unsaved changes', async () => {
  const { changes, root, conversation, hasUnsavedChanges, contents } = await changedByBoth();
  const { changed } = await changes.reviewUndo(conversation, { hasUnsavedChanges });
  await writeFile(join(root, 'c-after.txt'), 'by the user, once more');

  await changes.undo(conversation, { hasUnsavedChanges, alsoChanged: changed });

  expect(await contents()).toEqual(['original', 'original', 'by the user, once more', 'original', 'by Claude', 'original']);
  expect(changes.list(conversation).map(({ path }) => path)).toEqual(['c-after.txt', 'e-unsaved.txt']);
});

test('a file that another conversation changed since counts as changed by someone else', async () => {
  const { changes, root, conversation } = await openChanges({ 'a.txt': 'one' });
  await change(changes, { root, conversation, path: 'a.txt', after: 'two' });
  await change(changes, { root, conversation: randomUUID(), path: 'a.txt', after: 'three' });

  expect((await changes.reviewUndo(conversation, { hasUnsavedChanges: saved })).changed).toMatchObject([{ path: 'a.txt' }]);
});

test('three conversations that change files by turns each have their own record, and undo of one takes back its own files only', async () => {
  const { changes, root, storage } = await openChanges({ 'a.txt': 'one', 'b.txt': 'one', 'c.txt': 'one' });
  const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
  await change(changes, { root, conversation: first, path: 'a.txt', after: 'first' });
  await change(changes, { root, conversation: second, path: 'b.txt', after: 'second' });
  await change(changes, { root, conversation: third, path: 'c.txt', after: null });
  await change(changes, { root, conversation: first, path: 'a.txt', after: 'first again' });
  await change(changes, { root, conversation: second, path: 'new.txt', after: 'second' });
  await change(changes, { root, conversation: third, path: 'more.txt', after: 'third' });

  const again = await Changes.open(storage);
  const listed = () => [first, second, third].map((conversation) => again.list(conversation).map(({ path }) => path).sort());
  expect(listed()).toEqual([['a.txt'], ['b.txt', 'new.txt'], ['c.txt', 'more.txt']]);
  await again.undo(second, { hasUnsavedChanges: saved });

  expect(listed()).toEqual([['a.txt'], [], ['c.txt', 'more.txt']]);
  expect(await contentsOf(root)).toEqual(await contentsOfFiles({ 'a.txt': 'first again', 'b.txt': 'one', 'more.txt': 'third' }));
});

test('a folder that was swapped for a link leads undo nowhere else, and the other files are undone', async () => {
  const { changes, root, around, conversation } = await openChanges({ 'src/a.txt': 'one', 'z.txt': 'one' });
  const files = [['src/a.txt', 'two'], ['src/new.txt', 'new'], ['gone/new.txt', 'new'], ['z.txt', 'two']] as const;
  for (const [path, after] of files) await change(changes, { root, conversation, path, after, newFolders: path.startsWith('gone') ? ['gone'] : [] });
  await rename(join(root, 'src'), join(around, 'outside'));
  await linkFolder(join(around, 'outside'), join(root, 'src'));
  await rm(join(root, 'gone'), { recursive: true });
  await mkdir(join(around, 'empty'));
  await linkFolder(join(around, 'empty'), join(root, 'gone'));
  const outside = () => Promise.all(['outside', 'empty'].map((name) => contentsOf(join(around, name))));
  const before = await outside();

  await changes.undo(conversation, { hasUnsavedChanges: saved });

  expect(await outside()).toEqual(before);
  expect(await readFile(join(root, 'z.txt'), 'utf8')).toBe('one');
  const throughLink = expect.stringMatching(/through a link.*undo again/is) as string;
  expect(changes.list(conversation)).toMatchObject(['gone/new.txt', 'src/a.txt', 'src/new.txt'].map((path) => ({ path, problem: throughLink })));
});

test.skipIf(isRoot)('a read-only file doesn\'t stop the others, stays in the list, and can be undone once that is solved', async () => {
  const { changes, root, conversation } = await openChanges({ 'a.txt': 'one', 'b.txt': 'one', 'c.txt': 'one' });
  for (const path of ['a.txt', 'b.txt', 'c.txt']) await change(changes, { root, conversation, path, after: 'two' });
  await chmod(join(root, 'b.txt'), 0o444);
  onTestFinished(() => chmod(join(root, 'b.txt'), 0o666));

  await changes.undo(conversation, { hasUnsavedChanges: saved });

  const contents = () => Promise.all(['a.txt', 'b.txt', 'c.txt'].map((name) => readFile(join(root, name), 'utf8')));
  expect(await contents()).toEqual(['one', 'two', 'one']);
  expect(changes.list(conversation)).toMatchObject([{ path: 'b.txt', problem: expect.stringMatching(/read-only.*undo again/is) as string }]);

  await chmod(join(root, 'b.txt'), 0o666);
  await changes.undo(conversation, { hasUnsavedChanges: saved });
  expect(await contents()).toEqual(['one', 'one', 'one']);
  expect(changes.list(conversation)).toEqual([]);
});

test('a folder that Claude created stays if the user put something in it, and one the user removed comes back for a deleted file', async () => {
  const { changes, root, conversation } = await openChanges({ 'old/a.txt': 'one' });
  await change(changes, { root, conversation, path: 'new/a.txt', after: 'x', newFolders: ['new'] });
  await change(changes, { root, conversation, path: 'old/a.txt', after: null });
  await writeFile(join(root, 'new', 'mine.txt'), 'by the user');
  await rm(join(root, 'old'), { recursive: true });

  await changes.undo(conversation, { hasUnsavedChanges: saved });

  expect(Object.keys(await contentsOf(root))).toEqual(['new/', 'new/mine.txt', 'old/', 'old/a.txt']);
});

test('after an undo Claude is told about it once, and has to read a file again before it may replace it', async () => {
  const { tools, changes, conversation, folder } = await openProject({ 'a.txt': 'one', 'b.txt': 'one' });
  const run = (tool: string, args: object) => tools.run({ tool, args });
  // Found with the real Claude: told only to make changes the user asks for, it didn't make the one the user had just asked for.
  const TOLD = expect.stringMatching(/user undid your changes to .*\.txt.*don't bring back what was undone unless the user asks.*go on with what the user asks for now/is) as string;
  await run('read_file', { path: 'a.txt' });
  await run('write_file', { path: 'a.txt', content: 'two' });
  await run('edit_file', { path: 'b.txt', old_text: 'one', new_text: 'two' });
  await run('write_file', { path: 'new.txt', content: 'x' });
  await changes.undo(conversation, { hasUnsavedChanges: saved });

  expect(await run('edit_file', { path: 'b.txt', old_text: 'one', new_text: 'two' })).toEqual({ text: TOLD, isError: true });
  expect(await run('write_file', { path: 'new.txt', content: 'x' })).toEqual({ text: TOLD, isError: true });
  expect(await run('write_file', { path: 'new.txt', content: 'x' })).toMatchObject({ outcome: 'created' });

  expect(await run('read_file', { path: 'a.txt' })).toEqual({ text: TOLD, isError: false });
  expect((await run('read_file', { path: 'a.txt' })).text).toBe('1\tone');
  expect(await run('write_file', { path: 'a.txt', content: 'three' })).toMatchObject({ outcome: 'changed' });
  expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('three');

  await changes.undo(conversation, { hasUnsavedChanges: saved });
  await run('write_file', { path: 'a.txt', content: 'four' });
  expect(await run('write_file', { path: 'a.txt', content: 'four' }), 'it knows only its own version').toMatchObject({
    isError: true,
    text: expect.stringMatching(/read it again/i) as string,
  });
});
