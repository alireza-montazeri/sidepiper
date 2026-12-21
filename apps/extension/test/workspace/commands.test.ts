import { expect, test } from 'vitest';
import { openProject } from './support/project';

test.each([
  ['run_command', 'without a command', {}],
  ['run_command', 'with an empty command', { command: '' }],
  ['run_command', 'with no time at all', { command: 'npm test', timeout_seconds: 0 }],
  ['run_command', 'with more than 15 minutes', { command: 'npm test', timeout_seconds: 901 }],
  ['run_command', 'with a command of 2,001 characters', { command: 'x'.repeat(2_001) }],
  ['run_command', 'with a shell of its choice', { command: 'npm test', shell: 'powershell' }],
  ['start_app', 'with a number for a command', { command: 42 }],
  ['read_app_output', 'without an app', {}],
  ['stop_app', 'with force', { app_id: 'app-1', force: true }],
  ['check_url', 'without a url', { address: 'http://localhost:3000/' }],
])('%s %s is refused before anything is asked or run, and Claude is told what is wrong', async (tool, _description, args) => {
  const { tools } = await openProject({});

  expect(await tools.run({ tool, args })).toEqual({ text: expect.stringMatching(new RegExp(`^The arguments for ${tool} aren't right:\\n.+`, 's')) as string, isError: true });
});
