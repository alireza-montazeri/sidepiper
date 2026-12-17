'use strict';
/**
 * The tools Claude can use in a "code" conversation. The server only describes them.
 * The VS Code extension carries them out on the user's computer (extension/lib/workspaceTools.js).
 */
const text = (description) => ({ type: 'string', description });
const tool = (name, description, properties, required = Object.keys(properties)) => ({
  name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
});

const TOOLS = [
  tool('list_files', 'List files and folders in the project. Skips dependency and build folders.', {
    path: text('Folder to list, relative to the project. Use "." for the whole project.'),
  }),
  tool('read_file', 'Read a text file from the project. Long files come in parts.', {
    path: text('File path relative to the project'),
    start_line: { type: 'integer', minimum: 1, description: 'First line to return (default 1)' },
    line_count: { type: 'integer', minimum: 1, description: 'How many lines to return (default 2000)' },
  }, ['path']),
  tool('search_text', 'Find plain text in the project files. Not a regular expression. Ignores upper and lower case.', {
    text: text('The text to look for'),
    path: text('Folder to search (default: the whole project)'),
  }, ['text']),
  tool('write_file', 'Create a file, or replace all of an existing one. Creates missing folders.', {
    path: text('File path relative to the project'), content: text('The complete new content'),
  }),
  tool('edit_file', 'Replace text in an existing file. old_text must match exactly and occur once, unless replace_all is true.', {
    path: text('File path relative to the project'), old_text: text('The exact text to replace'), new_text: text('The text to put in its place'),
    replace_all: { type: 'boolean', description: 'Replace every occurrence' },
  }, ['path', 'old_text', 'new_text']),
  tool('delete_file', 'Delete one file from the project. The user is asked first.', { path: text('File path relative to the project') }),
  tool('run_command', "Run a command in the project folder on the user's computer and wait for it to finish. The user is asked first.", {
    command: text('The command line to run'),
    timeout_seconds: { type: 'integer', minimum: 1, maximum: 900, description: 'Stop it after this long (default 180)' },
  }, ['command']),
  tool('start_app', "Start something that keeps running on the user's computer, such as a development server. Returns its first output and web address. The user is asked first.", {
    command: text('The command line to run'),
  }),
  tool('read_app_output', 'Read the latest output of an app started with start_app.', { app_id: text('The id that start_app returned') }),
  tool('stop_app', 'Stop an app started with start_app.', { app_id: text('The id that start_app returned') }),
  tool('check_url', "Fetch a page from an app running on the user's own computer, to see whether it works. Only localhost addresses.", {
    url: text('For example http://localhost:3000/'),
  }),
];

module.exports = { TOOLS };
