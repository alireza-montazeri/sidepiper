import { spawnSync } from 'node:child_process';
import { MAX_FILE_BYTES, MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';
import { basename, join } from 'node:path';
import { expect, test } from 'vitest';
import { openProject, type ProjectTools } from './support/project';

const read = (args: Record<string, unknown>) => ({ tool: 'read_file', args });

/** Each line of an answer starts with its number and a tab. Notes come after a blank line and have no number. */
function numbered(text: string): Map<number, string> {
  const lines = new Map<number, string>();
  for (const line of text.split('\n\n')[0]?.split('\n') ?? []) {
    const match = /^(\d+)\t(.*)$/s.exec(line);
    if (match) lines.set(Number(match[1]), match[2] ?? '');
  }
  return lines;
}

/** Reads a file to the end the way Claude would: part after part, as each answer says. */
async function readAll(tools: ProjectTools, path: string): Promise<{ lines: string[]; answers: string[] }> {
  const lines: string[] = [];
  const answers: string[] = [];
  let start = 1;
  for (;;) {
    const { text, isError } = await tools.run(read({ path, start_line: start }));
    expect(isError, text).toBe(false);
    expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_LENGTH);
    answers.push(text);
    for (const [number, line] of numbered(text)) {
      expect(number).toBe(lines.length + 1);
      lines.push(line);
    }
    const next = /use start_line (\d+)/.exec(text);
    if (!next) return { lines, answers };
    start = Number(next[1]);
    expect(start).toBe(lines.length + 1);
  }
}

test('a long file comes in parts that together hold every line, each part saying how to read on', async () => {
  const original = Array.from({ length: 3000 }, (_, index) => `line ${index + 1}: ${'word '.repeat(index % 40)}`);
  const { tools } = await openProject({ 'notes.txt': original.join('\n') + '\n' });

  const { lines, answers } = await readAll(tools, 'notes.txt');

  expect(lines).toEqual(original);
  expect(answers.length).toBeGreaterThan(1);
  expect(answers[0]).toMatch(/Lines 1 to \d+ of 3000 in notes\.txt/);
});

/** Lines whose answer, numbers and tabs included, is exactly this long. */
function linesAnswering(length: number): string[] {
  const lines = Array.from({ length: 49 }, () => 'x'.repeat(900));
  const answer = lines.map((line, index) => `${String(index + 1)}\t${line}`).join('\n');
  lines[48] = 'x'.repeat(900 + length - answer.length);
  return lines;
}

test('a file that just fits in one answer comes whole, and one more character makes two parts with nothing lost', async () => {
  const fits = linesAnswering(MAX_TOOL_RESULT_LENGTH);
  const over = [...fits.slice(0, -1), `${fits.at(-1) ?? ''}x`];
  const { tools } = await openProject({ 'fits.txt': fits.join('\n'), 'over.txt': over.join('\n') });

  const whole = await tools.run(read({ path: 'fits.txt' }));
  expect(whole.text.length).toBe(MAX_TOOL_RESULT_LENGTH);
  expect([...numbered(whole.text).values()]).toEqual(fits);
  expect(whole.text).not.toMatch(/start_line/);
  const parts = await readAll(tools, 'over.txt');
  expect(parts.answers).toHaveLength(2);
  expect(parts.lines).toEqual(over);
});

test('the part asked for comes, and a start past the end says how many lines there are', async () => {
  const { tools } = await openProject({ 'list.txt': 'one\r\ntwo\rthree\nfour\n' });

  expect(await tools.run(read({ path: 'list.txt', start_line: 2, line_count: 2 }))).toEqual({
    text: '2\ttwo\n3\tthree\n\n(Lines 2 to 3 of 4 in list.txt. To read on, use start_line 4.)',
    isError: false,
  });
  expect(await tools.run(read({ path: 'list.txt', start_line: 4 }))).toEqual({ text: '4\tfour', isError: false });
  const past = await tools.run(read({ path: 'list.txt', start_line: 5 }));
  expect(past).toEqual({ text: expect.stringMatching(/list\.txt has 4 lines.*start_line from 1 to 4/) as string, isError: true });
});

test('a line of up to 2000 characters comes whole, and a longer one is cut with a note saying which and what to do', async () => {
  const { tools } = await openProject({
    'page.html': ['<p>', 'a'.repeat(2000), 'b'.repeat(2001), `${'c'.repeat(1999)}😀`, '</p>'].join('\n'),
    'bundle.min.js': 'd'.repeat(300_000),
  });

  const page = await tools.run(read({ path: 'page.html' }));
  const lines = numbered(page.text);
  expect(lines.get(2)).toBe('a'.repeat(2000));
  expect(lines.get(3)).toBe(`${'b'.repeat(2000)}…`);
  expect(lines.get(4)).toBe(`${'c'.repeat(1999)}…`);
  expect(page.text).toMatch(/Lines 3 and 4 were cut after 2000 characters.*search_text/s);
  const bundle = await tools.run(read({ path: 'bundle.min.js' }));
  expect(bundle.isError).toBe(false);
  expect(bundle.text.length).toBeLessThan(MAX_TOOL_RESULT_LENGTH);
  expect(bundle.text).toMatch(/^1\td{2000}…\n\n\(Line 1 was cut after 2000 characters/);
});

test('a file of up to 5 MB can be read, and a larger one, a folder or a file that isn\'t text is refused with what to do', async () => {
  const { tools } = await openProject({
    'just-fits.txt': 'a'.repeat(MAX_FILE_BYTES),
    'too-big.txt': 'a'.repeat(MAX_FILE_BYTES + 1),
    'photo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
    'src/index.html': '',
  });

  expect((await tools.run(read({ path: 'just-fits.txt' }))).isError).toBe(false);
  expect(await tools.run(read({ path: 'too-big.txt' }))).toEqual({ text: expect.stringMatching(/larger than 5 MB.*ask the user/s) as string, isError: true });
  expect(await tools.run(read({ path: 'photo.png' }))).toEqual({ text: expect.stringMatching(/isn't a text file/) as string, isError: true });
  expect(await tools.run(read({ path: 'src' }))).toEqual({ text: expect.stringMatching(/is a folder.*list_files/s) as string, isError: true });
});

test('UTF-16 is read, and a file in an older encoding is read with a warning that letters may be wrong', async () => {
  const utf16 = (text: string, mark: boolean) => new Uint8Array([...(mark ? [0xff, 0xfe] : []), ...Buffer.from(text, 'utf16le')]);
  const { tools } = await openProject({
    'marked.txt': utf16('Größe\r\nÜber', true),
    'unmarked.csv': utf16('name,price\r\ncafé,3', false),
    'excel.csv': new Uint8Array([...Buffer.from('caf'), 0xe9, ...Buffer.from(',3\r\n')]),
    'plain.txt': 'café',
    'empty.txt': '',
  });

  expect(await tools.run(read({ path: 'marked.txt' }))).toEqual({ text: '1\tGröße\n2\tÜber', isError: false });
  expect(await tools.run(read({ path: 'unmarked.csv' }))).toEqual({ text: '1\tname,price\n2\tcafé,3', isError: false });
  expect(await tools.run(read({ path: 'excel.csv' }))).toEqual({
    text: expect.stringMatching(/^1\tcafé,3\n\n\(.*isn't saved as UTF-8 or UTF-16.*letters .* may be wrong/s) as string,
    isError: false,
  });
  expect(await tools.run(read({ path: 'plain.txt' }))).toEqual({ text: '1\tcafé', isError: false });
  expect(await tools.run(read({ path: 'empty.txt' }))).toEqual({ text: '(empty.txt is empty.)', isError: false });
});

test('when the user has unsaved changes, Claude gets the saved file and a note saying so', async () => {
  const { tools } = await openProject({ 'index.html': '<h1>Saved</h1>', 'about.html': '<h1>About</h1>' }, {
    hasUnsavedChanges: (file) => basename(file) === 'index.html',
  });

  expect(await tools.run(read({ path: 'index.html' }))).toEqual({
    text: expect.stringMatching(/^1\t<h1>Saved<\/h1>\n\n\(The user has changes to this file in VS Code that aren't saved yet\. This is the saved version\.\)$/) as string,
    isError: false,
  });
  expect(await tools.run(read({ path: 'about.html' }))).toEqual({ text: '1\t<h1>About</h1>', isError: false });
});

// Windows has no named pipes in folders, so there is nothing to refuse there. Run on Linux and macOS.
test.skipIf(process.platform === 'win32')('a pipe in the project is refused before it is opened, so no tool waits for it, not even Stop', async () => {
  const { tools, folder } = await openProject({ 'notes.txt': 'price' });
  const made = spawnSync('mkfifo', [join(folder, 'pipe')], { encoding: 'utf8' });
  expect(made.status, made.stderr).toBe(0);
  const notOrdinary = { text: expect.stringMatching(/pipe isn't an ordinary file, so SidePiper leaves it alone/) as string, isError: true };

  expect(await tools.run(read({ path: 'pipe' }))).toEqual(notOrdinary);
  expect(await tools.run({ tool: 'search_text', args: { text: 'price', path: 'pipe' } })).toEqual(notOrdinary);
  expect(await tools.run({ tool: 'edit_file', args: { path: 'pipe', old_text: 'a', new_text: 'b' } })).toEqual(notOrdinary);
  expect(await tools.run({ tool: 'write_file', args: { path: 'pipe', content: 'b' } })).toEqual(notOrdinary);
  expect(await tools.run({ tool: 'delete_file', args: { path: 'pipe' } })).toEqual(notOrdinary);
  // A search of the whole project passes it by.
  expect(await tools.run({ tool: 'search_text', args: { text: 'price' } })).toEqual({ text: 'notes.txt:1: price', isError: false });
}, 10_000);
