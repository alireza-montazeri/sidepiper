import { randomUUID } from 'node:crypto';
import { chmod, cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Changes } from '../../src/workspace/changes';
import { change, contentsOf, openChanges } from './support/changes';

/** Not text, and not what any encoding would give back. */
const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x00]);
const SURE = () => Promise.resolve();

test('the exact original is on the disk before the file changes, and stays the first one however often Claude changes it', async () => {
  const { changes, root, storage, conversation } = await openChanges({ 'index.html': 'one\r\ntwo\n' });
  const kept = async () => Object.values(await contentsOf(storage)).filter((bytes) => bytes === Buffer.from('one\r\ntwo\n').toString('base64'));
  let keptBefore: string[] = [];

  await change(changes, {
    root, conversation, path: 'index.html', after: 'three',
    check: async () => {
      expect(await readFile(join(root, 'index.html'), 'utf8')).toBe('one\r\ntwo\n');
      keptBefore = await kept();
    },
  });
  expect(keptBefore).toHaveLength(1);
  expect(await readFile(join(root, 'index.html'), 'utf8')).toBe('three');
  await change(changes, { root, conversation, path: 'index.html', after: 'four' });

  expect(await kept()).toHaveLength(1);
  expect(Buffer.from((await changes.original(conversation, { root, path: 'index.html' })) ?? '').toString()).toBe('one\r\ntwo\n');
  expect(await readdir(root), 'nothing else is left in the project').toEqual(['index.html']);
});

test('if the original can\'t be saved, nothing is changed, and Claude is told why', async () => {
  const { changes, root, storage, conversation } = await openChanges({ 'index.html': 'one' });
  // A file where the folder should be. A full disk fails at the same place.
  await rm(storage, { recursive: true, force: true });
  await writeFile(storage, '');
  const before = await contentsOf(root);

  for (const [path, after] of [['index.html', 'two'], ['index.html', null], ['new/page.html', 'two']] as const) {
    await expect(change(changes, { root, conversation, path, after })).rejects.toThrow(/couldn't keep the original.*nothing was changed.*ask the user/is);
  }

  expect(await contentsOf(root)).toEqual(before);
  expect(changes.list(conversation)).toEqual([]);
});

test('if what is about to happen can\'t be noted, nothing is changed either', async () => {
  const { changes, root, storage, conversation } = await openChanges({ 'index.html': 'one', 'about.html': 'about' });
  await change(changes, { root, conversation, path: 'about.html', after: 'changed' });
  // Something that can't be replaced by a file.
  await rm(join(storage, conversation, 'record.json'));
  await mkdir(join(storage, conversation, 'record.json', 'in the way'), { recursive: true });

  await expect(change(changes, { root, conversation, path: 'index.html', after: 'two' })).rejects.toThrow(/couldn't keep the original.*nothing was changed/is);

  expect(await readFile(join(root, 'index.html'), 'utf8')).toBe('one');
  expect(changes.list(conversation).map(({ path }) => path)).toEqual(['about.html']);
});

test('the record is still there after a restart: each file once, with what became of it and how many lines', async () => {
  const { changes, root, storage, conversation } = await openChanges({ 'index.html': 'a\nb\nc\n', 'old.txt': 'x\ny', 'photo.png': PICTURE, 'mixed.txt': 'a\r\nb\n' });
  await change(changes, { root, conversation, path: 'index.html', after: 'a\nB\nc\nd\n' });
  await change(changes, { root, conversation, path: 'about.html', after: '<h1>\n</h1>\n' });
  await change(changes, { root, conversation, path: 'about.html', after: '<h1>\n' });
  await change(changes, { root, conversation, path: 'old.txt', after: null });
  await change(changes, { root, conversation, path: 'photo.png', after: null });
  await change(changes, { root, conversation, path: 'mixed.txt', after: 'a\nb\n' });
  await change(changes, { root, conversation, path: '__proto__', after: 'x' });
  await change(changes, { root, conversation: randomUUID(), path: 'elsewhere.txt', after: 'x' });

  for (const record of [changes, await Changes.open(storage)]) {
    expect(record.list(conversation)).toEqual([
      { path: '__proto__', kind: 'new', lines: { added: 1, removed: 0 }, problem: null },
      { path: 'about.html', kind: 'new', lines: { added: 1, removed: 0 }, problem: null },
      { path: 'index.html', kind: 'changed', lines: { added: 2, removed: 1 }, problem: null },
      { path: 'mixed.txt', kind: 'changed', lines: 'endings', problem: null },
      { path: 'old.txt', kind: 'deleted', lines: { added: 0, removed: 2 }, problem: null },
      { path: 'photo.png', kind: 'deleted', lines: 'notText', problem: null },
    ]);
    expect(record.conversations).toHaveLength(2);
  }
});

test('a file that is back to its original is no longer listed, and one that Claude created and deleted leaves nothing behind', async () => {
  const { changes, root, storage, conversation } = await openChanges({ 'index.html': 'one' });
  await change(changes, { root, conversation, path: 'index.html', after: 'two' });
  await change(changes, { root, conversation, path: 'index.html', after: 'one' });
  await changes.exclusively(() =>
    changes.make({ root, conversation, call: 'c', path: 'new/deep/page.html', before: null, after: Buffer.from('x'), newFolders: ['new', 'new/deep'], check: SURE }),
  );
  expect(changes.list(conversation).map(({ path }) => path)).toEqual(['new/deep/page.html']);

  await change(changes, { root, conversation, path: 'new/deep/page.html', after: null });

  expect(changes.list(conversation)).toEqual([]);
  expect(await readdir(root)).toEqual(['index.html']);
  expect(await readdir(storage)).toEqual([]);
});

test('a folder that someone else makes just before Claude would is left to them, also once it is empty', async () => {
  const { changes, root, conversation } = await openChanges({ 'index.html': 'one' });
  const theirs = () => mkdir(join(root, 'new'));

  await expect(change(changes, { root, conversation, path: 'new/deep/page.html', after: 'x', newFolders: ['new', 'new/deep'], check: theirs })).rejects.toThrow(/EEXIST/);
  expect(await contentsOf(root)).toMatchObject({ 'new/': '' });

  // Claude's own change ends with a tidy-up, which goes through the folders Claude made.
  await change(changes, { root, conversation, path: 'index.html', after: 'two' });
  await changes.undo(conversation, { hasUnsavedChanges: () => false });
  expect(Object.keys(await contentsOf(root))).toEqual(['index.html', 'new/']);
});

/** One of each kind of change, with what the record calls it. */
const EACH_KIND = [
  { path: 'src/index.html', after: 'two', outcome: 'changed', kind: 'changed' },
  { path: 'src/index.html', after: null, outcome: 'deleted', kind: 'deleted' },
  { path: 'new/page.html', after: 'two', outcome: 'created', kind: 'new' },
] as const;

/** Copies what is kept, and the project, at the moment just before a file takes its new contents. */
async function interrupted({ path, after }: (typeof EACH_KIND)[number]) {
  const opened = await openChanges({ 'src/index.html': 'one' });
  const { changes, root, around, conversation } = opened;
  const [storageThen, projectThen] = [join(around, 'storage-then'), join(around, 'project-then')];
  await change(changes, {
    root, conversation, path, after, call: 'the-call', newFolders: path.startsWith('new/') ? ['new'] : [],
    check: async () => {
      await cp(opened.storage, storageThen, { recursive: true });
      await cp(root, projectThen, { recursive: true });
    },
  });
  return { ...opened, storageThen, projectThen };
}

test.each(EACH_KIND)('after a crash just before a file is $outcome, the record shows that it wasn\'t, and nothing is left over', async (kind) => {
  const { root, storageThen, projectThen, conversation } = await interrupted(kind);
  await rm(root, { recursive: true });
  await cp(projectThen, root, { recursive: true });

  const changes = await Changes.open(storageThen);

  expect(changes.list(conversation)).toEqual([]);
  expect(changes.madeBy(conversation, 'the-call')).toBeNull();
  expect(await contentsOf(root)).toEqual({ 'src/': '', 'src/index.html': Buffer.from('one').toString('base64') });
  expect(await readdir(storageThen)).toEqual([]);
});

test.each(EACH_KIND)('after a crash just after a file was $outcome, the record shows that it was, and by which call', async (kind) => {
  const { root, storageThen, conversation } = await interrupted(kind);

  const changes = await Changes.open(storageThen);

  expect(changes.list(conversation)).toMatchObject([{ path: kind.path, kind: kind.kind }]);
  expect(changes.madeBy(conversation, 'the-call')).toBe(kind.outcome);
  expect(changes.madeBy(conversation, 'another-call')).toBeNull();
  const original = await changes.original(conversation, { root, path: kind.path });
  expect(original && Buffer.from(original).toString()).toBe(kind.outcome === 'created' ? null : 'one');
});

test('if the user edits the file after a crash that came just after the change, the original is still there', async () => {
  const { root, storageThen, conversation } = await interrupted(EACH_KIND[0]);
  await writeFile(join(root, 'src', 'index.html'), 'edited by the user');

  const changes = await Changes.open(storageThen);

  expect(Buffer.from((await changes.original(conversation, { root, path: 'src/index.html' })) ?? '').toString()).toBe('one');
});

test.each(['{"version": 1, "files": [', '', '{"version":1,"files":[{"path":"index.html"}]}'])('a damaged record, such as %j, is kept as it is and reported, and later changes can still be undone', async (damage) => {
  const { changes: before, root, storage, conversation } = await openChanges({ 'index.html': 'one', 'about.html': 'about' });
  await change(before, { root, conversation, path: 'index.html', after: 'two' });
  await writeFile(join(storage, conversation, 'record.json'), damage);
  const originals = async () => Object.values(await contentsOf(storage));

  const changes = await Changes.open(storage);
  expect(changes.isDamaged(conversation)).toBe(true);
  expect(changes.list(conversation)).toEqual([]);
  expect(changes.conversations).toEqual([conversation]);

  await change(changes, { root, conversation, path: 'about.html', after: 'new' });
  for (const record of [changes, await Changes.open(storage)]) {
    expect(record.isDamaged(conversation)).toBe(true);
    expect(record.list(conversation).map(({ path }) => path)).toEqual(['about.html']);
  }
  expect(await originals()).toEqual(expect.arrayContaining([damage, 'one', 'about'].map((text) => Buffer.from(text).toString('base64'))));
  expect(await readdir(join(storage, conversation)), 'the damaged record, the new one, and two originals').toHaveLength(4);

  await changes.keep(conversation);
  expect(await readdir(storage)).toEqual([]);
  expect(changes.isDamaged(conversation)).toBe(false);
});

test('Keep forgets the originals of that conversation only, and changes no file', async () => {
  const { changes, root, storage, conversation } = await openChanges({ 'index.html': 'one', 'about.html': 'about' });
  const other = randomUUID();
  await change(changes, { root, conversation, path: 'index.html', after: 'two' });
  await change(changes, { root, conversation: other, path: 'about.html', after: 'new' });
  const files = await contentsOf(root);

  await changes.keep(conversation);

  expect(await contentsOf(root)).toEqual(files);
  for (const record of [changes, await Changes.open(storage)]) expect(record.conversations).toEqual([other]);
  expect(await readdir(storage)).toEqual([other]);
});

test.each(['..', '', '../project'])('a conversation ID such as %j is refused before any folder is touched', async (id) => {
  const { changes, around, root, conversation } = await openChanges({ 'index.html': 'one' });
  await change(changes, { root, conversation, path: 'index.html', after: 'two' });
  const before = await contentsOf(around);

  await expect(changes.keep(id)).rejects.toThrow(/conversation/i);
  await expect(change(changes, { root, conversation: id, path: 'index.html', after: 'three' })).rejects.toThrow(/conversation/i);

  expect(await contentsOf(around)).toEqual(before);
});

/** Windows and macOS usually take "Index.html" and "index.html" for the same file, Linux doesn't. */
const ignoresCase = process.platform !== 'linux';

test.runIf(ignoresCase)('on Windows and macOS, two spellings of one name are one file with one original', async () => {
  const { changes, root, conversation } = await openChanges({ 'Index.html': 'one' });
  await change(changes, { root, conversation, path: 'Index.html', after: null });
  await change(changes, { root, conversation, path: 'index.html', after: 'two' });

  expect(changes.list(conversation)).toMatchObject([{ path: 'Index.html', kind: 'changed' }]);
  expect(Buffer.from((await changes.original(conversation, { root, path: 'INDEX.html' })) ?? '').toString()).toBe('one');
});

test.skipIf(ignoresCase)('on Linux, two spellings are two files', async () => {
  const { changes, root, conversation } = await openChanges({ 'Index.html': 'one', 'index.html': 'two' });
  await change(changes, { root, conversation, path: 'Index.html', after: 'three' });
  await change(changes, { root, conversation, path: 'index.html', after: 'four' });

  expect(changes.list(conversation)).toHaveLength(2);
  expect(Buffer.from((await changes.original(conversation, { root, path: 'index.html' })) ?? '').toString()).toBe('two');
});

test.skipIf(process.platform === 'win32')('a script that may be run still may after a change', async () => {
  const { changes, root, conversation } = await openChanges({ 'build.sh': 'one' });
  await chmod(join(root, 'build.sh'), 0o754);

  await change(changes, { root, conversation, path: 'build.sh', after: 'two' });

  expect((await stat(join(root, 'build.sh'))).mode & 0o777).toBe(0o754);
});

test('a large file whose every line changed is counted without a long wait', async () => {
  const lines = (word: string) => Array.from({ length: 300_000 }, (_, index) => `${word} ${String(index)}`).join('\n');
  const { changes, root, conversation } = await openChanges({ 'data.csv': lines('one') });
  const started = performance.now();

  await change(changes, { root, conversation, path: 'data.csv', after: lines('two') });

  expect(changes.list(conversation)[0]?.lines).toEqual({ added: 300_000, removed: 300_000 });
  expect(performance.now() - started).toBeLessThan(3_000);
});
