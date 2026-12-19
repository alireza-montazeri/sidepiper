// @vitest-environment jsdom
// Before anything from the panel, which needs VS Code from the start.
import './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { picture } from '../../../../test/support/pictures';
import { Conversation } from '../../panel/chat/Conversation';
import { openRemembered } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedConversation, type ScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const mainButton = () => screen.getByRole('button', { name: /^(Send|Sending…|Stop|Stopping…)$/ });
const attachInput = () => screen.getByLabelText<HTMLInputElement>('Attach files');
const alertText = () => screen.getByRole('alert').textContent;

/** The names in the box, in order. */
function attachedNames(): string[] {
  const list = screen.queryByRole('list', { name: 'Attached files' });
  if (!list) return [];
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.name')?.textContent ?? '');
}

/** What is still in the box, ready to send again. */
const kept = () => ({ text: messageBox().value, files: attachedNames() });

const SCREEN = picture('png', 400, 300);
const pngFile = (name: string, bytes: Uint8Array<ArrayBuffer> = SCREEN) => new File([bytes], name, { type: 'image/png' });
const textFile = (name: string, text: string) => new File([text], name, { type: 'text/plain' });

function hide(): void {
  cleanup();
}

async function show(): Promise<void> {
  render(<Conversation />);
  await until(() => screen.queryByRole('textbox') !== null);
}

/** Attaches the files and types the text, then waits until Send can be pressed. */
async function prepare(user: UserEvent, files: File[], text: string): Promise<void> {
  await user.upload(attachInput(), files);
  await until(() => attachedNames().length === files.length);
  messageBox().focus();
  await user.keyboard(text);
  await until(() => mainButton().getAttribute('aria-disabled') === 'false');
}

function messagesTo(server: ScriptedServer, conversation: ScriptedConversation) {
  return server.asked.filter(({ method, path }) => method === 'POST' && path === `/v1/sessions/${conversation.id}/messages`);
}

test('text and files stay after a failure at each stage, and leave the box only once the server has accepted them', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer();
  await openSidePiper(server);
  await show();
  await prepare(user, [pngFile('screen.png'), textFile('notes.txt', 'Buy milk')], 'Look');
  const inBox = { text: 'Look', files: ['screen.png', 'notes.txt'] };

  await user.keyboard('{Enter}');
  (await server.next('POST', '/v1/sessions')).answer(429, { error: 'This server has 200 conversations. Delete one, then send again.' });
  await until(() => alertText().includes('200 conversations'));
  expect(kept(), 'the conversation could not start').toEqual(inBox);

  await user.keyboard('{Enter}');
  const conversation = server.conversation();
  (await server.next('POST', '/v1/sessions')).answer(200, { session: conversation.summary });
  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answer(413, {
    error: 'This message is too long. The limit is 500 KB of text, attached text files included. Shorten it, or send it in parts.',
  });
  await until(() => alertText().includes('This message is too long.'));
  expect(kept(), 'the server refused the message').toEqual(inBox);

  await user.keyboard('{Enter}');
  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).drop();
  // The load that began when the conversation opened, and the one after the message, which alone can tell.
  await server.answerLoad(conversation);
  await server.answerLoad(conversation);
  await until(() => alertText().includes("didn't reach the server"));
  expect(kept(), 'no answer came, and the conversation shows it did not arrive').toEqual(inBox);

  await user.keyboard('{Enter}');
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  expect(message.body).toEqual({
    text: 'Look',
    attachments: [
      { kind: 'picture', name: 'screen.png', type: 'image/png', data: Buffer.from(SCREEN).toString('base64') },
      { kind: 'text', name: 'notes.txt', text: 'Buy milk' },
    ],
  });
  await settle();
  expect(kept(), 'not before the server has accepted it').toEqual(inBox);
  conversation.begin('Look');
  message.answer(200, { session: conversation.summary });

  await until(() => kept().text === '' && kept().files.length === 0);
});

test('a message whose answer was lost is not sent again if the server has it, files included', async () => {
  const user = userEvent.setup();
  const { server, conversation } = await openRemembered([]);
  await prepare(user, [pngFile('screen.png')], 'Look');

  await user.keyboard('{Enter}');
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  conversation.miss(() => {
    conversation.add({ kind: 'user', text: 'Look', attachments: [{ kind: 'picture', id: randomUUID(), name: 'screen.png', type: 'image/png', size: SCREEN.length }] });
  });
  message.drop();
  await server.answerLoad(conversation);

  await until(() => kept().text === '' && kept().files.length === 0);
  await user.keyboard('{Enter}');
  await settle();
  expect(messagesTo(server, conversation)).toHaveLength(1);
});

test('attached files stay when the panel is drawn again, but after VS Code starts again only the text does, with a note', async () => {
  const user = userEvent.setup();
  const { server, conversation, running } = await openRemembered();
  await prepare(user, [pngFile('screen.png'), textFile('notes.txt', 'Buy milk')], 'Look');

  hide();
  await show();
  expect(kept()).toEqual({ text: 'Look', files: ['screen.png', 'notes.txt'] });

  hide();
  await running.restart();
  await show();
  await server.answerLoad(conversation);
  await until(() => messageBox().value === 'Look');
  expect(attachedNames()).toEqual([]);
  expect(screen.getByText(/files aren't kept: screen\.png and notes\.txt\. Attach them again\./)).toBeDefined();

  await user.upload(attachInput(), [pngFile('screen.png')]);
  await until(() => attachedNames().length === 1);
  expect(screen.queryByText(/files aren't kept/)).toBeNull();
});

test('a large message is given the time it needs to upload, as long as the server would wait for it', async () => {
  const user = userEvent.setup();
  const { server, conversation } = await openRemembered([]);
  await prepare(user, [pngFile('photo.png', picture('png', 1000, 1000, { size: 4 * 1024 * 1024 }))], 'Look');
  controlClock();

  fireEvent.keyDown(messageBox(), { key: 'Enter' });
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  for (let seconds = 0; seconds < 60; seconds += 10) {
    server.keepAlive();
    await vi.advanceTimersByTimeAsync(10_000);
  }
  conversation.begin('Look');
  message.answer(200, { session: conversation.summary });

  await until(() => kept().text === '' && kept().files.length === 0);
  expect(server.asked.filter(({ method }) => method === 'GET'), 'no load to find out whether it arrived').toHaveLength(1);
});

test('an upload the server stopped waiting for says what to do, and keeps the files', async () => {
  const user = userEvent.setup();
  const { server, conversation } = await openRemembered([]);
  await prepare(user, [pngFile('screen.png')], 'Look');

  await user.keyboard('{Enter}');
  (await server.next('POST', `/v1/sessions/${conversation.id}/messages`)).answerEmpty(408);

  await until(() => alertText().includes('took too long to reach the server'));
  expect(alertText()).toMatch(/Remove some pictures, or send them in another message/);
  expect(kept()).toEqual({ text: 'Look', files: ['screen.png'] });
});
