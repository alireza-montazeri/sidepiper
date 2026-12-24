// @vitest-environment jsdom
import './support/fakeVsCode';
import type { HistoryItem, SessionMode, Skill } from '@sidepiper/protocol';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { temporaryFolder } from '../workspace/support/project';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const SKILLS: readonly Skill[] = [
  { name: 'code-review', description: 'Look for mistakes', hint: '[low|high]' },
  { name: 'simplify', description: 'Clean up the changed code', hint: '[<target>]' },
  { name: 'team:tidy', description: 'Put files in order', hint: '' },
  { name: 'verify', description: 'See whether a change works', hint: '' },
];

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const list = () => screen.queryByRole('listbox', { name: 'Skills' });
const options = () => Array.from(list()?.querySelectorAll<HTMLElement>('[role=option]') ?? []);
const offered = () => options().map(({ textContent }) => textContent);
/** What a screen reader says is chosen, by what the box points at. */
const marked = () => {
  const id = messageBox().getAttribute('aria-activedescendant');
  const option = id === null ? null : document.getElementById(id);
  expect(options().filter((one) => one.getAttribute('aria-selected') === 'true')).toEqual(option ? [option] : []);
  return option?.textContent;
};
const note = () => screen.getByRole('status', { name: 'Skill' }).textContent;
const sendButton = () => screen.getByRole('button', { name: /^(Send|Stop)/ });

/** A conversation with a server that offers these skills, or is from before Task 23. */
async function open({ mode = 'code', skills = SKILLS }: { readonly mode?: SessionMode; readonly skills?: readonly Skill[] | null } = {}) {
  const user = userEvent.setup();
  const server = await startScriptedServer(skills ? { skills } : {});
  const conversation = server.conversation([{ kind: 'user', text: 'Hello' }], { mode });
  const kept = mode === 'code' ? { rememberedCode: conversation.id } : { remembered: conversation.id };
  await openSidePiper(server, { folder: { status: 'ready', path: await temporaryFolder() }, ...kept });
  render(<Conversation mode={mode} />);
  await server.answerLoad(conversation);
  await untilSame(conversation);
  await until(() => messageBox().placeholder !== '' && !messageBox().readOnly);
  await user.click(messageBox());
  /** What the next message told the server. */
  const sent = async () => {
    const request = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
    const body = request.body as { readonly text: string };
    conversation.begin(body.text);
    request.answer(200, { session: conversation.summary });
    await until(() => messageBox().value === '');
    return body;
  };
  return { user, server, conversation, sent };
}

test('"/" opens the skills with what each is for, and typing on narrows them', async () => {
  const { user } = await open();
  expect(messageBox().placeholder).toMatch(/type \/ for skills/);
  expect(list()).toBeNull();

  await user.keyboard('/');

  expect(offered()).toEqual([
    '/code-review Look for mistakes',
    '/simplify Clean up the changed code',
    '/team:tidy Put files in order',
    '/verify See whether a change works',
  ]);
  expect(note()).toBe('4 skills. Enter starts the marked one, Tab lets you add to it.');
  expect(messageBox().getAttribute('aria-controls')).toBe(list()?.id);
  await user.keyboard('T');
  expect(offered(), 'a skill of a plugin is found by its own name too').toEqual(['/team:tidy Put files in order']);
  expect(note()).toBe('1 skill. Enter starts the marked one, Tab lets you add to it.');
  await user.keyboard('{Backspace}i');
  expect(offered(), 'also in the middle of a name, after those that start with it').toHaveLength(4);
  await user.keyboard('mp');
  expect(offered()).toEqual(['/simplify Clean up the changed code']);
  await user.keyboard('ort');
  expect(list()).toBeNull();
  expect(note()).toBe('No skill is called import here, so Claude gets this as plain text.');
  await user.clear(messageBox());
  expect(note()).toBe('');
});

test('those that start with what was typed come first', async () => {
  const { user } = await open({ skills: ['make-tidy', 'untidy', 'tidy', 'team:tidy'].map((name) => ({ name, description: '', hint: '' })) });

  await user.keyboard('/tidy');

  expect(offered().map((text) => text.trim())).toEqual(['/tidy', '/make-tidy', '/team:tidy', '/untidy']);
});

test('the arrow keys mark one, and Enter starts it', async () => {
  const { user, sent } = await open();
  await user.keyboard('/');
  expect(marked()).toMatch(/^\/code-review/);
  await user.keyboard('{ArrowUp}');
  expect(marked(), 'from the first to the last').toMatch(/^\/verify/);
  await user.keyboard('{ArrowDown}{ArrowDown}');
  expect(marked()).toMatch(/^\/simplify/);

  await user.keyboard('{Enter}');

  expect(await sent()).toEqual({ text: '/simplify', skill: 'simplify' });
  expect(list()).toBeNull();
  expect(note()).toBe('');
  await user.keyboard('/');
  expect(marked(), 'the next list starts at its top').toMatch(/^\/code-review/);
});

test.each([
  ['Tab', async (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Tab}')],
  ['a click', async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('option', { name: /simplify/ }))],
])('%s puts the skill in the box, to add to it', async (_, choose) => {
  const { user, sent } = await open();
  await user.keyboard('/sim');

  await choose(user);

  expect(messageBox().value).toBe('/simplify ');
  expect(document.activeElement).toBe(messageBox());
  expect(list()).toBeNull();
  expect(note()).toBe('Starts the skill simplify. You can add: [<target>]');
  await user.keyboard('src{Enter}');
  expect(await sent()).toEqual({ text: '/simplify src', skill: 'simplify' });
});

test('Escape closes the list until the box is empty, and what was typed goes as text', async () => {
  const { user, sent } = await open();
  await user.keyboard('/sim{Escape}');
  expect(list()).toBeNull();
  expect(messageBox().value).toBe('/sim');
  expect(messageBox().hasAttribute('aria-activedescendant')).toBe(false);
  await user.keyboard('p');
  expect(list()).toBeNull();

  await user.keyboard('{Enter}');

  expect(await sent()).toEqual({ text: '/simp' });
  await user.keyboard('/');
  expect(list()).not.toBeNull();
});

test.each([
  ['a command of Claude Code itself', '/config'],
  ['a skill further on', 'Use /simplify'],
  ['a space before it', ' /simplify'],
  ['more than the name', '/simplify-all src'],
  ['another case', '/Simplify src'],
  ['a path', '/etc/hosts is wrong'],
])('%s stays text', async (_, text) => {
  const { user, sent } = await open();
  await user.type(messageBox(), text);

  await user.keyboard('{Enter}');

  expect(await sent()).toEqual({ text });
});

test('a path is not taken for the name of a skill', async () => {
  const { user } = await open();

  await user.keyboard('/etc/hosts is wrong');

  expect(note()).toBe('');
});

test('a chat has no skills', async () => {
  const { user, sent } = await open({ mode: 'chat' });
  expect(messageBox().placeholder).toBe('Ask Claude');

  await user.keyboard('/simplify');

  expect(list()).toBeNull();
  expect(note()).toBe('');
  await user.keyboard('{Enter}');
  expect(await sent()).toEqual({ text: '/simplify' });
});

test('with a server from before, "/" is only text', async () => {
  const { user, sent } = await open({ skills: null });
  expect(messageBox().placeholder).toBe('Ask Claude');

  await user.keyboard('/simplify');

  expect(list()).toBeNull();
  expect(note()).toBe('');
  await user.keyboard('{Enter}');
  expect(await sent()).toEqual({ text: '/simplify' });
});

test('while Claude works, Enter only puts the skill in the box', async () => {
  const { user, server, conversation } = await open();
  conversation.begin('Go on');
  await until(() => sendButton().textContent === 'Stop');

  await user.keyboard('/ver');
  expect(note()).toBe('1 skill. Enter puts the marked one in the box.');
  await user.keyboard('{Enter}');

  expect(messageBox().value).toBe('/verify ');
  await settle();
  expect(server.asked.filter(({ method }) => method === 'POST')).toEqual([]);
});

test('an Enter that belongs to an input method chooses nothing, and the list goes when the box loses the keyboard', async () => {
  const { user } = await open();
  await user.keyboard('/');

  fireEvent.keyDown(messageBox(), { key: 'Enter', isComposing: true });
  await settle();
  expect(messageBox().value).toBe('/');
  expect(list()).not.toBeNull();

  await user.keyboard('{Shift>}{Tab}{/Shift}');
  expect(document.activeElement).not.toBe(messageBox());
  expect(list()).toBeNull();
  await user.click(messageBox());
  expect(list()).not.toBeNull();
});

test('a skill that the server no longer has leaves the message in the box, with why', async () => {
  const { user, server, conversation } = await open();
  await user.keyboard('/verify{Enter}');

  const request = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  request.answer(400, { error: 'This server doesn\'t offer the skill "verify". Type "/" to see the ones it has, or connect again if it was added just now.' });

  await until(() => screen.queryByText(/doesn't offer the skill "verify"/) !== null);
  expect(messageBox().value).toBe('/verify');
});

test('skills added on the server show after the next connection', async () => {
  const { user, server } = await open();
  server.skills = [{ name: 'deploy', description: 'Put it\u202eonline', hint: '' }];
  server.dropStreams();

  await user.keyboard('/');

  await until(() => offered().length === 1);
  expect(offered()).toEqual(['/deploy Put it\\u{202e}online']);
});

test('an open list stays open when the server offers fewer after a new connection', async () => {
  const { user, server, sent } = await open();
  await user.keyboard('/{ArrowUp}');
  expect(marked()).toMatch(/^\/verify/);

  server.skills = SKILLS.slice(0, 1);
  server.dropStreams();
  await until(() => offered().length === 1);

  expect(marked()).toMatch(/^\/code-review/);
  await until(() => sendButton().ariaDisabled !== 'true' && note().includes('starts'));
  await user.keyboard('{Enter}');
  expect(await sent()).toEqual({ text: '/code-review', skill: 'code-review' });
});

test('the conversation says which skill Claude used by itself, and which files of skills it read', async () => {
  const { conversation } = await open();
  conversation.begin('Clean up');
  const step = (tool: string, target: string, rest: object) => {
    conversation.add({ kind: 'step', tool, target, ...rest } as HistoryItem);
  };

  step('use_skill', 'simplify', { status: 'done' });
  step('read_skill_file', 'tidy/notes/how.md', { status: 'done' });
  step('read_skill_file', '/etc/passwd', { status: 'failed' });

  await until(() => screen.queryByText('Used the skill simplify') !== null);
  await until(() => screen.queryByText('Read tidy/notes/how.md, a file of a skill') !== null);
  await until(() => screen.queryByText("Couldn't read /etc/passwd as a file of a skill") !== null);
});
