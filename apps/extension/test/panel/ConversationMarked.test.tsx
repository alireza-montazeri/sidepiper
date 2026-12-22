// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { shownEntries } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

// The server's words, wherever they show or are read aloud, show a code for each character that shows as nothing or
// turns the text around (96). Claude's reply itself and what the user wrote show as they are.

afterEach(cleanup);

/** What a screen reader has been given to say, oldest first. */
const announced = () => [...screen.getByRole('log', { name: 'New messages' }).children].map(({ textContent }) => textContent);

test("the server's words in a conversation show, and are read aloud, with a code for each hidden character", async () => {
  const server = await startScriptedServer();
  const conversation = server.conversation([
    { kind: 'user', text: 'Look at my files', attachments: [{ kind: 'text', name: 'notes\u202etxt.exe', size: 1 }] },
    { kind: 'step', tool: 'read_file', target: 'src/\u200bmain.ts', status: 'done' },
    { kind: 'step', tool: 'list_files', target: 'src\u202e', status: 'done' },
    { kind: 'step', tool: 'search_text', target: 'pass\u200bword', status: 'done' },
    { kind: 'step', tool: 'odd\u202etool', target: 'x', status: 'done' },
    { kind: 'note', text: 'Stopped\u200b.' },
  ]);
  await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  await server.answerLoad(conversation);
  await until(() => shownEntries().length === 2);

  conversation.add({ kind: 'note', text: 'Claude is\u202e done.' });
  conversation.add({ kind: 'error', text: 'Claude stopped\u2066. Try\u200b again.', actor: 'user' });
  await until(() => shownEntries().length === 4);

  expect(screen.getByText('notes\\u{202e}txt.exe')).toBeDefined();
  expect(screen.getByText('Read src/\\u{200b}main.ts')).toBeDefined();
  expect(screen.getByText('Listed the files in src\\u{202e}')).toBeDefined();
  expect(screen.getByText("Searched for 'pass\\u{200b}word'")).toBeDefined();
  expect(screen.getByText('Used odd\\u{202e}tool')).toBeDefined();
  expect(shownEntries().slice(1, 3)).toEqual([
    { label: 'Note', text: 'Stopped\\u{200b}.' },
    { label: 'Note', text: 'Claude is\\u{202e} done.' },
  ]);
  expect(shownEntries()[3]?.text).toMatch(/^Claude stopped\\u\{2066\}\..*Try\\u\{200b\} again\.$/);
  expect(announced()).toEqual(['Note: Claude is\\u{202e} done.', 'Problem: Claude stopped\\u{2066}. Try\\u{200b} again.']);
});

test('what the server says when it refuses a message shows with a code for each hidden character, and cut', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  const conversation = server.conversation([{ kind: 'user', text: 'Hello' }]);
  await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  await server.answerLoad(conversation);
  await until(() => shownEntries().length === 1);
  const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
  await user.type(box, 'Again');
  await until(() => screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled') === 'false');
  await user.keyboard('{Enter}');

  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(409, { error: `This conversation is\u202e full. ${'w'.repeat(1_000_000)}` });

  await until(() => (screen.queryByRole('alert')?.textContent ?? '').includes('full.'));
  const alert = screen.getByRole('alert').textContent;
  expect(alert).toContain('This conversation is\\u{202e} full.');
  expect(alert.length).toBeLessThan(3_000);
});

test("a model's name from the server shows with a code for each hidden character", async () => {
  const server = await startScriptedServer({ models: ['odd\u202emodel', 'haiku'] });
  await openSidePiper(server);
  render(<Conversation />);
  const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Model' });
  await until(() => screen.queryByRole('combobox', { name: 'Model' }) !== null && picker().value !== '');

  expect([...picker().options].map(({ textContent }) => textContent)).toEqual(['odd\\u{202e}model', expect.stringMatching(/^Haiku: \w/)]);
  expect(picker().value, 'still the name the server gave').toBe('odd\u202emodel');
});
