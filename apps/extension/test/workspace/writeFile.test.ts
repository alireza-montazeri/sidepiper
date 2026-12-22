import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_FILE_BYTES } from '@sidepiper/protocol';
import { expect, onTestFinished, test } from 'vitest';
import { contentsOf } from './support/changes';
import { canLinkFiles, isRoot, linkFolder, openProject, type Files } from './support/project';

const write = (path: string, content: string) => ({ tool: 'write_file', args: { path, content } });
const read = (path: string, args: object = {}) => ({ tool: 'read_file', args: { path, ...args } });

/** A project in which what Claude does can be followed. */
async function openForWriting(files: Files, options?: Parameters<typeof openProject>[1]) {
  const project = await openProject(files, options);
  const inside = (path: string) => join(project.folder, ...path.split('/'));
  return { ...project, inside, now: (path: string) => readFile(inside(path), 'utf8') };
}

test('creates a file with its folders, and says so', async () => {
  const { tools, now, changes, conversation, folder } = await openForWriting({ 'src/index.html': 'one' });

  expect(await tools.run(write('src\\new/deep/page.html', '<h1>\n</h1>\n'))).toEqual({
    text: 'Created src/new/deep/page.html.',
    isError: false,
    outcome: 'created',
  });
  expect(await now('src/new/deep/page.html')).toBe('<h1>\n</h1>\n');
  expect(changes.list(conversation)).toEqual([{ path: 'src/new/deep/page.html', kind: 'new', lines: { added: 2, removed: 0 }, problem: null }]);
  expect(await readdir(join(folder, 'src', 'new', 'deep'))).toEqual(['page.html']);
});

test('replaces a file that Claude has read, and one that Claude wrote itself, without reading it again', async () => {
  const { tools, now } = await openForWriting({ 'a.txt': 'one' });
  await tools.run(read('a.txt'));

  expect(await tools.run(write('a.txt', 'two'))).toEqual({ text: 'Changed a.txt.', isError: false, outcome: 'changed' });
  expect(await tools.run(write('a.txt', 'three'))).toMatchObject({ isError: false });
  expect(await tools.run({ tool: 'edit_file', args: { path: 'a.txt', old_text: 'three', new_text: 'four' } })).toMatchObject({ isError: false });
  expect(await tools.run(write('a.txt', 'five'))).toMatchObject({ isError: false });
  await tools.run(write('b.txt', 'one'));
  expect(await tools.run(write('b.txt', 'two'))).toMatchObject({ isError: false });

  expect([await now('a.txt'), await now('b.txt')]).toEqual(['five', 'two']);
});

test('the same contents again change nothing, and are not a mistake', async () => {
  const { tools, changes, conversation } = await openForWriting({ 'a.txt': 'one\r\n' });
  await tools.run(read('a.txt'));

  expect(await tools.run(write('a.txt', 'one\n'))).toEqual({ text: expect.stringMatching(/already.*nothing was changed/i) as string, isError: false });
  expect(changes.list(conversation)).toEqual([]);
});

test('a file that Claude has not read in this conversation is not replaced', async () => {
  const { tools, now } = await openForWriting({ 'a.txt': 'one' });
  await tools.run({ ...read('a.txt'), sessionId: randomUUID() });

  expect(await tools.run(write('a.txt', 'two'))).toEqual({ text: expect.stringMatching(/a\.txt already exists.*haven't read it.*edit_file/s) as string, isError: true });
  expect(await now('a.txt')).toBe('one');
});

test('what the user saved since Claude last read or wrote the file is not lost', async () => {
  const { tools, inside, now } = await openForWriting({ 'a.txt': 'one' });
  await tools.run(read('a.txt'));
  await writeFile(inside('a.txt'), 'one, and a paragraph by the user');

  const refused = { text: expect.stringMatching(/a\.txt has changed since you last read.*read it again/is) as string, isError: true };
  expect(await tools.run(write('a.txt', 'two'))).toEqual(refused);
  expect(await now('a.txt')).toBe('one, and a paragraph by the user');

  await tools.run(read('a.txt'));
  await tools.run(write('a.txt', 'three'));
  await writeFile(inside('a.txt'), 'the user again');
  expect(await tools.run(write('a.txt', 'four'))).toEqual(refused);
  expect(await now('a.txt')).toBe('the user again');
});

test('a file that Claude has read only in part is not replaced until it has read the rest', async () => {
  const { tools, now } = await openForWriting({ 'a.txt': '1\n2\n3\n4\n', 'long.txt': `${'x'.repeat(5_000)}\n2` });
  await tools.run(read('a.txt', { start_line: 3 }));
  await tools.run(read('a.txt', { line_count: 1 }));

  expect(await tools.run(write('a.txt', 'new'))).toMatchObject({ isError: true, text: expect.stringMatching(/line 1 of 4.*start_line 2/s) as string });
  await tools.run(read('a.txt', { start_line: 2 }));
  expect(await tools.run(write('a.txt', 'new'))).toMatchObject({ isError: false });
  expect(await now('a.txt')).toBe('new');

  // Claude would write such a line back without its end.
  await tools.run(read('long.txt'));
  expect(await tools.run(write('long.txt', 'new'))).toMatchObject({ isError: true, text: expect.stringMatching(/line 1.*too long.*edit_file/is) as string });
});

test.each([
  ['Windows line endings', 'a\r\nb\r\n', 'a\nnew\nb\n', 'a\r\nnew\r\nb\r\n'],
  ['mixed line endings around the change', 'a\r\nb\nc\r\nd\n', 'a\nb\nC\nd\n', 'a\r\nb\nC\r\nd\n'],
  ['a marker at the start', '\uFEFFa\n', 'b\n', '\uFEFFb\n'],
  ['a file that was empty', '', 'a\nb', 'a\nb'],
])('a replaced file keeps %s', async (_, before, content, after) => {
  const { tools, now } = await openForWriting({ 'a.txt': before });
  await tools.run(read('a.txt'));

  expect(await tools.run(write('a.txt', content))).toMatchObject({ isError: false });

  expect(await now('a.txt')).toBe(after);
});

test.each([
  ['a picture', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]), /isn't a text file/],
  ['text in an old Western encoding', Buffer.from('caf\xe9\r\n', 'latin1'), /isn't saved as UTF-8.*save it as UTF-8/is],
  ['UTF-8 with one damaged letter after the marker', Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0xff]), /without losing something.*save it as UTF-8/is],
])('%s is refused, because it could not be written back exactly', async (_, before, why) => {
  const { tools, folder } = await openForWriting({ 'a.txt': before });
  await tools.run(read('a.txt'));

  for (const call of [write('a.txt', 'new'), { tool: 'edit_file', args: { path: 'a.txt', old_text: 'a', new_text: 'b' } }]) {
    expect(await tools.run(call)).toEqual({ text: expect.stringMatching(why) as string, isError: true });
  }
  expect(await readFile(join(folder, 'a.txt'))).toEqual(Buffer.from(before));
});

test('a file that would be larger than 5 MB is refused, counted in bytes', async () => {
  const { tools, folder } = await openForWriting({ 'large.txt': 'x'.repeat(MAX_FILE_BYTES) });

  expect(await tools.run(write('a.txt', 'é'.repeat(MAX_FILE_BYTES / 2 + 1)))).toMatchObject({ isError: true, text: expect.stringMatching(/5 MB.*smaller/s) as string });
  expect(await tools.run({ tool: 'edit_file', args: { path: 'large.txt', old_text: 'x', new_text: 'xy', replace_all: true } })).toMatchObject({
    isError: true,
    text: expect.stringMatching(/5 MB/) as string,
  });
  expect(await readdir(folder)).toEqual(['large.txt']);
});

const edit = (old_text: string, new_text: string) => ({ tool: 'edit_file', args: { path: 'a.txt', old_text, new_text } });

test('an original that can not be kept is called a full drive only when the system says so', async () => {
  const { tools, around, conversation, now } = await openForWriting({ 'a.txt': 'one' });
  // A file where the folder for this conversation's originals should be.
  await mkdir(join(around, 'storage'), { recursive: true });
  await writeFile(join(around, 'storage', conversation), '');

  const { text, isError } = await tools.run(edit('one', 'two'));

  expect(isError).toBe(true);
  expect(text).toMatch(/^SidePiper couldn't keep the original of a\.txt, so nothing was changed \(the system said E[A-Z]+\)\. Try it once more\./);
  expect(text).not.toMatch(/full|space/);
  expect(await now('a.txt')).toBe('one');
});

// Writing to /dev/full always fails as on a full drive, and only Linux has it.
test.runIf(process.platform === 'linux')('a full drive is called that, with what the user can do', async () => {
  const { tools, around, conversation, now } = await openForWriting({ 'a.txt': 'one' });
  const kept = join(around, 'storage', conversation);
  await mkdir(kept, { recursive: true, mode: 0o700 });
  // Where the record of changes is written first.
  await symlink('/dev/full', join(kept, 'record.json.new'));

  expect(await tools.run(edit('one', 'two'))).toEqual({
    text: "SidePiper couldn't keep the original of a.txt, because the drive with VS Code's data is full, so nothing was changed. Ask the user to make space on it, then try again.",
    isError: true,
  });
  expect(await now('a.txt')).toBe('one');
});

test("an earlier copy of the original that can not be read is said to be that, not a full drive", async () => {
  const { tools, around, conversation, now } = await openForWriting({ 'a.txt': 'one' });
  await tools.run(edit('one', 'two'));
  const kept = join(around, 'storage', conversation);
  // The copy is the one file named by an ID. A folder in its place can't be read as a file.
  const copies = (await readdir(kept)).filter((name) => /^[\da-f-]{36}$/.test(name));
  expect(copies).toHaveLength(1);
  await rm(join(kept, copies[0] ?? ''));
  await mkdir(join(kept, copies[0] ?? ''));

  const { text, isError } = await tools.run(edit('two', 'three'));

  expect(isError).toBe(true);
  expect(text).toMatch(
    /^SidePiper couldn't read the copy it kept of a\.txt from before your first change \(the system said E[A-Z]+\), so nothing was changed\. Ask the user to keep or undo the changes in the Code tab, then try again\.$/,
  );
  expect(await now('a.txt')).toBe('two');
});

test('a file with changes that the user has not saved is refused, and Claude is told to ask', async () => {
  const unsaved: string[] = [];
  const { tools, folder, now } = await openForWriting({ 'a.txt': 'one' }, { hasUnsavedChanges: (file) => unsaved.includes(file) });
  await tools.run(read('a.txt'));
  unsaved.push(join(folder, 'a.txt'));

  for (const call of [write('a.txt', 'two'), { tool: 'edit_file', args: { path: 'a.txt', old_text: 'one', new_text: 'two' } }]) {
    expect(await tools.run(call)).toEqual({ text: expect.stringMatching(/a\.txt.*aren't saved.*ask the user to save/is) as string, isError: true });
  }
  expect(await now('a.txt')).toBe('one');
});

test.skipIf(isRoot)('a read-only file is refused', async () => {
  const { tools, inside, now } = await openForWriting({ 'a.txt': 'one' });
  await tools.run(read('a.txt'));
  await chmod(inside('a.txt'), 0o444);
  onTestFinished(() => chmod(inside('a.txt'), 0o666));

  expect(await tools.run(write('a.txt', 'two'))).toEqual({ text: expect.stringMatching(/a\.txt is read-only.*ask the user/is) as string, isError: true });
  expect(await now('a.txt')).toBe('one');
});

test.skipIf(process.platform === 'win32')('a new file gets the usual permissions of this computer', async () => {
  const { tools, inside } = await openForWriting({ 'a.txt': '' });
  await tools.run(write('b.txt', 'x'));

  expect((await stat(inside('b.txt'))).mode).toBe((await stat(inside('a.txt'))).mode);
});

test.each([
  ['../outside.txt', /leads out of the project/],
  ['C:/outside.txt', /full path/],
  ['//server/share/a.txt', /network/],
  ['.env', /passwords or keys.*change it.*tell the user what to put in it/is],
  ['new/.ssh/config', /passwords or keys/],
  ['.git/hooks/pre-commit', /\.git folder.*change/s],
  ['CON', /plain name/],
  ['a.txt:stream', /plain name/],
  ['what?.txt', /can't be used in the name/],
  ['photo\u202Egnp.txt', /can't be used in the name/],
  ['src', /is a folder/],
  ['src/a.txt/b.txt', /src\/a\.txt is a file, not a folder/],
  ['.', /is a folder/],
])('"%s" is refused, and nothing is created', async (path, why) => {
  const { tools, around } = await openForWriting({ 'src/a.txt': 'one' });
  const before = await contentsOf(around);

  expect(await tools.run(write(path, 'x'))).toEqual({ text: expect.stringMatching(why) as string, isError: true });

  expect(await contentsOf(around)).toEqual(before);
});

test('nothing is created through a linked folder that leads out of the project, and a link inside it leads to the real file', async () => {
  const { tools, folder, around, now } = await openForWriting({ 'real/a.txt': 'one' });
  await mkdir(join(around, 'outside'));
  await linkFolder(join(around, 'outside'), join(folder, 'out'));
  await linkFolder(join(folder, 'real'), join(folder, 'linked'));

  expect(await tools.run(write('out/new/b.txt', 'x'))).toMatchObject({ isError: true, text: expect.stringMatching(/through a link/) as string });
  expect(await readdir(join(around, 'outside'))).toEqual([]);
  expect(await tools.run(write('linked/b.txt', 'x'))).toMatchObject({ text: 'Created real/b.txt.' });
  expect(await now('real/b.txt')).toBe('x');

  await rm(join(around, 'outside'), { recursive: true });
  expect(await tools.run(write('out/b.txt', 'x'))).toMatchObject({ isError: true, text: expect.stringMatching(/link.*doesn't exist/s) as string });
});

test.runIf(await canLinkFiles())('a link to a file outside the project is not written through', async () => {
  const { tools, folder, around } = await openForWriting({});
  await writeFile(join(around, 'outside.txt'), 'one');
  await symlink(join(around, 'outside.txt'), join(folder, 'link.txt'), 'file');
  await symlink(join(around, 'nowhere.txt'), join(folder, 'dangling.txt'), 'file');

  for (const path of ['link.txt', 'dangling.txt']) expect(await tools.run(write(path, 'x'))).toMatchObject({ isError: true });

  expect(await readFile(join(around, 'outside.txt'), 'utf8')).toBe('one');
  expect((await readdir(around)).sort()).toEqual(['outside.txt', 'project']);
});
