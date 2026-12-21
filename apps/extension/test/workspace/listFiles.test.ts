import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { addFiles, linkFolder, openProject } from './support/project';

const list = (path?: string) => ({ tool: 'list_files', args: path === undefined ? {} : { path } });

/** The list without its notes, which come after a blank line. */
const entries = (text: string) => text.split('\n\n')[0]?.split('\n') ?? [];

test('the list shows each level in full before the next, and marks what Claude may not read or what tools made', async () => {
  const { tools } = await openProject({
    'README.md': '',
    'src/index.html': '',
    'src/lib/util.ts': '',
    'src/lib/deep/x.ts': '',
    '.env': '',
    'node_modules/react/index.js': '',
    '.git/config': '',
    'docs/guide.md': '',
  });

  const { text, isError } = await tools.run(list());

  expect(isError).toBe(false);
  expect(entries(text)).toEqual([
    '.env  (off limits)',
    '.git/  (off limits)',
    'docs/',
    'node_modules/  (made by tools)',
    'README.md',
    'src/',
    'docs/guide.md',
    'src/index.html',
    'src/lib/',
    'src/lib/deep/',
    'src/lib/util.ts',
    'src/lib/deep/x.ts',
  ]);
  expect(text).toMatch(/"off limits".*passwords or keys/);
  expect(text).toMatch(/"made by tools".*To see inside one, use list_files with its path/);
});

test('a long list stops when the answer is full, with every top-level entry in it and a note on how to see more', async () => {
  const files: Record<string, string> = {};
  // Long names fill the answer with few files, which a busy computer makes in time.
  const longName = 'component-with-a-long-name-'.repeat(4);
  for (let folder = 0; folder < 40; folder += 1) {
    for (let file = 0; file < 12; file += 1) files[`folder-${String(folder).padStart(2, '0')}/${longName}${String(file)}.tsx`] = '';
  }
  const { tools } = await openProject(files);

  const { text, isError } = await tools.run(list());

  expect(isError).toBe(false);
  expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_LENGTH);
  const shown = entries(text);
  expect(shown.slice(0, 40)).toEqual(Array.from({ length: 40 }, (_, folder) => `folder-${String(folder).padStart(2, '0')}/`));
  expect(shown.length).toBeLessThan(40 + 480);
  expect(shown.every((line) => line.endsWith('/') || line.endsWith('.tsx'))).toBe(true);
  expect(text).toMatch(/The list stops here.*use list_files with the path of one of the folders/s);
});

test('a folder can be listed by its path, a folder made by tools too, and an empty one says so', async () => {
  const { tools, folder } = await openProject({ 'src/app/main.ts': '', 'node_modules/react/index.js': '', 'README.md': '' });
  await mkdir(join(folder, 'empty'));

  expect(entries((await tools.run(list('src'))).text)).toEqual(['src/app/', 'src/app/main.ts']);
  expect(entries((await tools.run(list('node_modules'))).text)).toEqual(['node_modules/react/', 'node_modules/react/index.js']);
  expect(await tools.run(list('empty'))).toEqual({ text: '(The folder "empty" is empty.)', isError: false });
  expect(await tools.run(list('README.md'))).toEqual({ text: expect.stringMatching(/README\.md is a file.*read_file/) as string, isError: true });
});

test('a link is shown but not followed', async () => {
  const { tools, folder, around } = await openProject({ 'src/index.html': '' });
  await addFiles(around, { 'outside/notes.txt': '' });
  await linkFolder(join(around, 'outside'), join(folder, 'elsewhere'));

  const { text } = await tools.run(list());

  expect(entries(text)).toEqual(['elsewhere  (link)', 'src/', 'src/index.html']);
  expect(text).toMatch(/"link".*lead somewhere else/);
});
