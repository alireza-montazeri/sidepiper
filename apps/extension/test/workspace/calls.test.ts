import { join } from 'node:path';
import { MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { isRoot, lockFile, openProject } from './support/project';

test('a tool this version doesn\'t know is refused with a word about updating SidePiper', async () => {
  const { tools } = await openProject({ 'index.html': '' });

  expect(await tools.run({ tool: 'run_command', args: { command: 'ls' } })).toEqual({
    text: expect.stringMatching(/doesn't have a tool called "run_command".*update/is) as string,
    isError: true,
  });
});

test.each([
  ['read_file', {}],
  ['read_file', { path: 42 }],
  ['read_file', { path: 'index.html', start_line: 0 }],
  ['read_file', { path: 'index.html', extra: true }],
  ['list_files', 'src'],
  ['search_text', { text: '' }],
])('%s with the arguments %j is refused with what was wrong', async (tool, args) => {
  const { tools } = await openProject({ 'index.html': '' });

  const refused = await tools.run({ tool, args });

  expect(refused.isError).toBe(true);
  expect(refused.text).toMatch(new RegExp(`The arguments for ${tool} aren't right`));
});

test.each([
  ['a tool with a very long name', { tool: 'x'.repeat(100_000), args: {} }],
  ['arguments with very long names', { tool: 'read_file', args: { path: 'index.html', ['x'.repeat(100_000)]: true } }],
])('the answer to %s fits all the same, and says that it was cut', async (_what, call) => {
  const { tools } = await openProject({ 'index.html': '' });

  const { text, isError } = await tools.run(call);

  expect(isError).toBe(true);
  expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_LENGTH);
  expect(text).toMatch(/x…\n\n\(The rest was left out because this answer was too long\.\)$/);
});

test.skipIf(isRoot)('a file or folder the system won\'t open gives Claude an error that says so, and a list or search names it', async () => {
  const { tools, folder } = await openProject({ 'locked.txt': 'price', 'open.txt': 'price', 'shut/inside.txt': 'price' });
  await lockFile(join(folder, 'locked.txt'));
  await lockFile(join(folder, 'shut'));

  expect(await tools.run({ tool: 'read_file', args: { path: 'locked.txt' } })).toEqual({
    text: expect.stringMatching(/couldn't open locked\.txt.*doesn't allow it.*ask the user/is) as string,
    isError: true,
  });
  expect(await tools.run({ tool: 'search_text', args: { text: 'price' } })).toEqual({
    text: expect.stringMatching(/^open\.txt:1: price\n\n\(Not searched because they couldn't be opened: locked\.txt, shut\/\.\)$/) as string,
    isError: false,
  });
  expect(await tools.run({ tool: 'list_files', args: {} })).toEqual({
    text: expect.stringMatching(/^locked\.txt\nopen\.txt\nshut\/\n\n\(The folder shut\/ couldn't be opened, so what is in it isn't listed\.\)$/) as string,
    isError: false,
  });
});
