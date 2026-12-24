// @vitest-environment jsdom
import './support/fakeVsCode';
import type { HistoryItem, StepStatus } from '@sidepiper/protocol';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { controlClock, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { reconnect, shownEntries, untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const READY = { status: 'ready', path: 'C:\\photos' } as const;
const messageBox = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });

test.each([
  ['noFolder', 'Open a folder first', /no folder is open/i, 'Open folder', 'openFolder'],
  ['notLocal', 'This folder isn\'t on this computer', /can't reach it.*open a folder on this computer/is, 'Open folder', 'openFolder'],
  ['restricted', 'VS Code doesn\'t trust this folder yet', /can't read it.*if you know where its files come from/is, 'Trust this folder…', 'manageTrust'],
] as const)('with the folder "%s", Code explains it and helps with the keyboard alone, and works once it is solved', async (status, title, explanation, button, asked) => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const running = await openSidePiper(server, { folder: { status } });
  render(<Conversation mode="code" />);

  const shown = await screen.findByRole('region', { name: title });
  expect(shown.textContent).toMatch(explanation);
  expect(messageBox(), 'nothing to write in, because Claude could do nothing').toBeNull();
  await user.tab();
  expect(document.activeElement).toBe(within(shown).getByRole('button', { name: button }));
  await user.keyboard('{Enter}');
  await until(() => running.helped.length === 1);
  expect(running.helped).toEqual([asked]);

  running.changeFolder(READY);
  await until(() => messageBox() !== null);
  expect(screen.queryByRole('region', { name: title })).toBeNull();
});

test.each(['noFolder', 'notLocal', 'restricted'] as const)('with the folder "%s", Chat works as always', async (status) => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  await openSidePiper(server, { folder: { status } });
  render(<Conversation mode="chat" />);
  await until(() => messageBox() !== null);

  await user.keyboard('Hello');
  // Once it is connected.
  await until(() => screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled') === 'false');
  await user.keyboard('{Enter}');

  const started = await server.next('POST', '/v1/sessions');
  expect(started.body).toEqual({ project: 'project-one', mode: 'chat', model: 'haiku' });
});

test('Code and Chat each have their own conversations, unsent text and place to go on, side by side', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const chat = server.conversation([{ kind: 'user', text: 'About cats' }]);
  const code = server.conversation([{ kind: 'user', text: 'About the photo page' }], { mode: 'code' });
  const running = await openSidePiper(server, { folder: READY, remembered: chat.id, rememberedCode: code.id });
  const panel = render(<Conversation mode="code" />);
  await server.answerLoad(chat);
  await server.answerLoad(code);
  await untilSame(code);

  await user.click(screen.getByRole('button', { name: 'Conversations' }));
  const list = screen.getByRole('region', { name: 'Conversations in this folder' });
  expect(within(list).getAllByRole('button', { name: /^About/ }).map(({ textContent }) => textContent)).toEqual([expect.stringContaining('About the photo page')]);
  await user.click(within(list).getByRole('button', { name: 'Close' }));
  await user.type(screen.getByRole('textbox', { name: 'Message to Claude' }), 'Make it wider');
  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await until(() => shownEntries().length === 0);
  await user.type(screen.getByRole('textbox', { name: 'Message to Claude' }), 'Fix it{Enter}');

  const started = await server.next('POST', '/v1/sessions');
  expect(started.body).toEqual({ project: 'project-one', mode: 'code', env: { system: expect.stringMatching(/^(windows|macos|linux|other)$/) as string }, model: 'haiku' });
  panel.unmount();
  render(<Conversation mode="chat" />);
  await until(() => shownEntries().length === 1);
  expect(shownEntries()).toEqual([{ label: 'You', text: 'About cats' }]);
  expect(messageBox()?.value).toBe('');
  expect(running.kept.chat.conversation?.id, 'the chat is still the one to go on with').toBe(chat.id);
});

const step = (tool: string, target: string, status: StepStatus): HistoryItem => ({ kind: 'step', tool, target, status });

/** Opens a Code conversation that was used last. */
async function openCode(history: readonly HistoryItem[]) {
  const server = await startScriptedServer();
  const conversation = server.conversation(history, { mode: 'code' });
  await openSidePiper(server, { folder: READY, rememberedCode: conversation.id });
  render(<Conversation mode="code" />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  return { server, conversation };
}

test.each([
  ['read_file', 'src/index.html', ['Reading src/index.html…', 'Read src/index.html', "Couldn't read src/index.html", 'Stopped reading src/index.html']],
  ['list_files', '', ['Listing the files of the project…', 'Listed the files of the project', "Couldn't list the files of the project", 'Stopped listing the files of the project']],
  ['list_files', 'src', ['Listing the files in src…', 'Listed the files in src', "Couldn't list the files in src", 'Stopped listing the files in src']],
  ['search_text', 'price', ["Searching for 'price'…", "Searched for 'price'", "Couldn't search for 'price'", "Stopped searching for 'price'"]],
  ['run_command', 'npm install --yes', ['Running npm install --yes…', 'Ran npm install --yes', "Running npm install --yes didn't succeed", 'Stopped running npm install --yes']],
  ['start_app', 'npm run dev', ['Starting npm run dev…', 'Started npm run dev', "Starting npm run dev didn't succeed", 'Stopped starting npm run dev']],
  ['read_app_output', 'app-1', ['Reading what an app printed…', 'Read what an app printed', "Couldn't read what an app printed", 'Stopped reading what an app printed']],
  ['stop_app', 'app-1', ['Stopping an app…', 'Stopped an app', "Couldn't stop an app", 'Stopped stopping an app']],
  ['check_url', 'http://localhost:5173/', ['Checking http://localhost:5173/…', 'Checked http://localhost:5173/', "Couldn't check http://localhost:5173/", 'Stopped checking http://localhost:5173/']],
  // From a newer server.
  ['make_tea', 'green', ['Using make_tea…', 'Used make_tea', "Couldn't use make_tea", 'Stopped using make_tea']],
])('a step with %s on "%s" says in words how it goes, and changes where it is', async (tool, target, [running = '', done = '', failed = '', stopped = '']) => {
  const { conversation } = await openCode([{ kind: 'user', text: 'What is this?' }, step(tool, target, 'running'), { kind: 'assistant', text: 'A photo page.' }]);
  const words = () => [...screen.getByRole('region', { name: 'Conversation' }).children].map((entry) => entry.textContent);
  expect(words()).toEqual(['YouWhat is this?', running, 'ClaudeA photo page.']);

  for (const [status, text] of [['done', done], ['failed', failed], ['stopped', stopped]] as const) {
    conversation.replace(1, step(tool, target, status));
    await until(() => words()[1] !== running && words()[1] === text);
  }
  expect(words()).toEqual(['YouWhat is this?', stopped, 'ClaudeA photo page.']);
});

test.each([
  ['npm test', 'npm', 'Node.js'],
  ['python3 manage.py migrate', 'python3', 'Python'],
] as const)("a command whose program isn't installed (%s) says which one, and that the user has to install it", async (target, missingProgram, install) => {
  await openCode([{ kind: 'user', text: 'Run the tests' }, { kind: 'step', tool: 'run_command', target, status: 'failed', missingProgram }]);

  const [, shown] = [...screen.getByRole('region', { name: 'Conversation' }).children].map((entry) => entry.textContent);
  expect(shown).toBe(`${missingProgram} isn't installed on this computer, so ${target} couldn't run. Install ${install}, then ask Claude to try again.`);
});

test('steps are not announced, and leave room for what is', async () => {
  controlClock();
  const { server, conversation } = await openCode([{ kind: 'user', text: 'What is this?' }]);
  const announced = () => [...screen.getByRole('log', { name: 'New messages' }).children].map(({ textContent }) => textContent);
  conversation.miss(() => {
    conversation.add({ kind: 'assistant', text: "I'll look." });
    for (let index = 0; index < 20; index++) conversation.add(step('read_file', `page-${String(index)}.html`, 'done'));
  });

  await reconnect(server);
  await server.answerLoad(conversation);
  await until(() => screen.queryByText('Read page-19.html') !== null);

  expect(announced()).toEqual(["Claude: I'll look."]);
});
