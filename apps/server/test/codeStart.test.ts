import { expect, test } from 'vitest';
import { captureOutput } from './support/captureOutput';
import { startChat } from './support/startChat';

const CODE = { mode: 'code', env: { system: 'macos' } };
const NAMES = ['list_files', 'read_file', 'search_text', 'write_file', 'edit_file', 'delete_file', 'run_command', 'start_app', 'read_app_output', 'stop_app', 'check_url'];
const TOOLS = NAMES.map((name) => `mcp__sidepiper__${name}`);

/** Claude may have started without them by chance, but nobody but the owner can take a tool away. */
const MISSING = { actor: 'user', cause: 'missingTools' } as const;
const TOO_MANY = { actor: 'owner', cause: 'unexpectedTools' } as const;

test.each<[string, string[], RegExp, typeof MISSING | typeof TOO_MANY]>([
  ['without the tool server', ['WebSearch'], /without the tools.*list_files, read_file, search_text, write_file, edit_file, delete_file, run_command, start_app, read_app_output, stop_app, check_url\..*send your message again/is, MISSING],
  ['without one of its tools', ['WebSearch', ...TOOLS.slice(1)], /without the tools.*: list_files\..*send your message again/is, MISSING],
  ['without the tool to delete a file', ['WebSearch', ...TOOLS.filter((tool) => !tool.endsWith('delete_file'))], /without the tools.*: delete_file\..*send your message again/is, MISSING],
  ['without the tool to check a page', ['WebSearch', ...TOOLS.slice(0, -1)], /without the tools.*: check_url\..*send your message again/is, MISSING],
  ['without the tools for commands and apps', ['WebSearch', ...TOOLS.slice(0, 6)], /without the tools.*: run_command, start_app, read_app_output, stop_app, check_url\..*send your message again/is, MISSING],
  ['without any tool', [], /without the tools.*list_files, read_file, search_text, write_file.*send your message again/is, MISSING],
  ['with a tool too many', ['WebSearch', 'Bash', ...TOOLS], /shouldn't have: Bash\..*send your message again/is, TOO_MANY],
])('Claude started %s is stopped before it answers, and the user reads what to do', async (_description, tools, problem, who) => {
  captureOutput();
  const { client, imitate } = await startChat({ tools, reply: [{ write: 'An answer made up without the project.' }] });
  const id = await client.start(CODE);

  await client.say(id, 'What does this project do?');
  await client.ended(id);

  expect((await client.load(id)).history).toEqual([
    { kind: 'user', text: 'What does this project do?' },
    { kind: 'error', text: expect.stringMatching(problem) as string, ...who },
  ]);
  expect(client.heard(id).some(({ type }) => type === 'delta')).toBe(false);
  await imitate({});
  await client.say(id, 'And now?');
  await client.ended(id, 2);
  expect((await client.load(id)).history.at(-1)).toEqual({ kind: 'assistant', text: 'Hello from Claude.' });
});
