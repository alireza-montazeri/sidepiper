import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_FILE_BYTES, MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';
import { expect, onTestFinished, test, vi } from 'vitest';
import { openProject } from './support/project';

const search = (text: string, path?: string) => ({ tool: 'search_text', args: path === undefined ? { text } : { text, path } });

/** The matches without the notes, which come after a blank line. */
const matches = (text: string) => text.split('\n\n')[0]?.split('\n') ?? [];

test('each line with the text is shown with its file and number, and the answer names what wasn\'t searched', async () => {
  const { tools } = await openProject({
    'index.html': '<h1>Photos</h1>\n<p class="price">PRICE: 3</p>\r\n',
    'src/shop.ts': 'export const price = 3;\nconst Price = price * 2;\n// nothing here',
    'README.md': 'No match in here.',
    '.env': 'PRICE_API_KEY=pelican',
    'node_modules/shop/index.js': 'price',
    '.git/config': 'price',
    'photo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x70, 0x72, 0x69, 0x63, 0x65]),
    'big.log': `price\n${'x'.repeat(MAX_FILE_BYTES)}`,
  });

  const { text, isError } = await tools.run(search('price'));

  expect(isError).toBe(false);
  expect(matches(text)).toEqual(['index.html:2: <p class="price">PRICE: 3</p>', 'src/shop.ts:1: export const price = 3;', 'src/shop.ts:2: const Price = price * 2;']);
  expect(text).not.toContain('pelican');
  expect(text).toMatch(/Not searched because tools made them: node_modules\/\..*search_text with its path/);
  expect(text).toMatch(/Not searched because they usually hold passwords or keys, or Git's own records: \.env, \.git\/\./);
  expect(text).toMatch(/Not searched because they are larger than 5 MB: big\.log\./);
});

test('when the answer is full, the rest is left out with a note, and a long line shows only the text around the match', async () => {
  const many = Array.from({ length: 3000 }, (_, index) => `const price${String(index)} = ${String(index)}; // the price of item ${String(index)}`);
  const { tools } = await openProject({
    'a-minified.js': `${'a'.repeat(5000)}price${'b'.repeat(5000)}`,
    'prices.ts': many.join('\n'),
  });

  const { text, isError } = await tools.run(search('price'));

  expect(isError).toBe(false);
  expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_LENGTH);
  const shown = matches(text);
  expect(shown[0]).toBe(`a-minified.js:1: …${'a'.repeat(100)}price${'b'.repeat(100)}…`);
  expect(shown[1]).toBe(`prices.ts:1: ${many[0] ?? ''}`);
  expect(shown.length).toBeLessThan(3001);
  expect(text).toMatch(/More matches were left out.*search in a smaller folder or for longer text/s);
});

test('a full answer with very long names in its notes still fits, and says how many names it left out', async () => {
  // About as long as a path may be on macOS, which allows the least.
  const deep = ['a', 'b', 'c'].map((letter) => letter.repeat(240)).join('/');
  const keys = Array.from({ length: 12 }, (_, index) => [`${deep}/${String(index)}.pem`, 'price']);
  const made = ['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'vendor', 'venv', '.next', '.nuxt', '.cache', '.idea'].map((name) => [`${deep}/${name}/index.js`, 'price']);
  const many = Array.from({ length: 3000 }, (_, index) => `const price${String(index)} = ${String(index)}; // the price of item ${String(index)}`);
  const { tools } = await openProject({ ...(Object.fromEntries([...keys, ...made]) as Record<string, string>), 'prices.ts': many.join('\n') });

  const { text, isError } = await tools.run(search('price'));

  expect(isError).toBe(false);
  expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_LENGTH);
  expect(text).toMatch(/More matches were left out/);
  expect(text).toMatch(/Not searched because tools made them: .+ and \d+ more\. To search one/);
  expect(text).toMatch(/usually hold passwords or keys.*: .+ and \d+ more\.\)$/);
});

/** A project of many small files that all have the text. */
const manyFiles = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`notes/${String(index).padStart(4, '0')}.txt`, 'price']));

test('a search that takes too long stops after 10 seconds with what it found so far, and says so', async () => {
  const { tools } = await openProject(manyFiles(200));
  let now = Date.now();
  // The clock is read for every file and folder on the way, so 100 readings make the 10 seconds.
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 100));
  onTestFinished(() => {
    clock.mockRestore();
  });

  const { text, isError } = await tools.run(search('price'));

  expect(isError).toBe(false);
  const found = matches(text);
  expect(found.length).toBeGreaterThan(0);
  expect(found.length).toBeLessThan(200);
  expect(found[0]).toBe('notes/0000.txt:1: price');
  expect(text).toMatch(/The search stopped after 10 seconds.*search in a smaller folder/s);
});

test('a search can be stopped halfway, and then ends at once without an answer for Claude', async () => {
  const { tools } = await openProject(manyFiles(200));
  const stop = new AbortController();

  const searching = tools.run(search('price'), stop.signal);
  setImmediate(() => {
    stop.abort();
  });

  expect(await searching).toEqual({ text: expect.stringMatching(/stopped/i) as string, isError: true });
  const stopped = new AbortController();
  stopped.abort();
  expect(await tools.run(search('price'), stopped.signal)).toEqual({ text: expect.stringMatching(/stopped/i) as string, isError: true });
});

/** A project of many folders and no files, which a search can only walk. */
async function openFolders(count: number) {
  const project = await openProject({});
  for (let index = 0; index < count; index += 1) await mkdir(join(project.folder, 'empty', String(index).padStart(4, '0'), 'deeper'), { recursive: true });
  return project;
}

test('a search that takes too long while it only walks folders also stops after 10 seconds, and says so', async () => {
  const { tools } = await openFolders(100);
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 4000));
  onTestFinished(() => {
    clock.mockRestore();
  });

  const { text, isError } = await tools.run(search('price'));

  expect(isError).toBe(false);
  expect(text).toMatch(/The search stopped after 10 seconds.*search in a smaller folder/s);
});

test('a search can be stopped while it only walks folders', async () => {
  const { tools } = await openFolders(300);
  const stop = new AbortController();

  const searching = tools.run(search('price'), stop.signal);
  setImmediate(() => {
    stop.abort();
  });

  expect(await searching).toEqual({ text: expect.stringMatching(/stopped/i) as string, isError: true });
});

test('a search can be kept to a folder or one file, a folder made by tools included, and finding nothing says so', async () => {
  const { tools } = await openProject({ 'src/shop.ts': 'price', 'docs/prices.md': 'Price list', 'node_modules/shop/index.js': 'price' });

  expect(await tools.run(search('price', 'src'))).toEqual({ text: 'src/shop.ts:1: price', isError: false });
  expect(await tools.run(search('price', 'node_modules'))).toEqual({ text: 'node_modules/shop/index.js:1: price', isError: false });
  expect(await tools.run(search('price', 'docs/prices.md'))).toEqual({ text: 'docs/prices.md:1: Price list', isError: false });
  expect(await tools.run(search('pelican', 'src'))).toEqual({ text: 'No matches for "pelican".', isError: false });
});
