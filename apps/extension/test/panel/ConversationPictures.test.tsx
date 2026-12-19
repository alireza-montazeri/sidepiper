// @vitest-environment jsdom
// Before anything from the panel, which needs VS Code from the start.
import './support/fakeVsCode';
import { randomUUID } from 'node:crypto';
import type { Attached, HistoryItem } from '@sidepiper/protocol';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { picture } from '../../../../test/support/pictures';
import { Conversation } from '../../panel/chat/Conversation';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedConversation, type ScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

function pictureOf(name: string, bytes: Uint8Array): Extract<Attached, { kind: 'picture' }> {
  return { kind: 'picture', id: randomUUID(), name, type: 'image/png', size: bytes.length };
}

/** The user's message that says this, as drawn. */
function messageSaying(text: string): HTMLElement {
  const found = screen.getAllByRole('article').find((entry) => entry.querySelector('.text')?.textContent === text);
  if (!found) throw new Error(`No message says "${text}".`);
  return found;
}

/** Each file of a message as the user sees it: a picture by its description, anything else by what it says. */
function shownFiles(message: HTMLElement): string[] {
  const list = within(message).queryByRole('list', { name: 'Files' });
  if (!list) return [];
  return within(list)
    .getAllByRole('listitem')
    .map((item) => {
      const shown = item.querySelector('img');
      return shown ? `picture: ${shown.alt}, ${shown.src}` : item.textContent;
    });
}

/** Opens the conversation that SidePiper used last, and waits until its entries are drawn. */
async function reopen(history: HistoryItem[]): Promise<{ server: ScriptedServer; conversation: ScriptedConversation }> {
  const server = await startScriptedServer();
  const conversation = server.conversation(history);
  await openSidePiper(server, { remembered: conversation.id });
  render(<Conversation />);
  await server.answerLoad(conversation);
  await until(() => screen.queryAllByRole('article').length === history.length);
  return { server, conversation };
}

async function answerPicture(server: ScriptedServer, conversation: ScriptedConversation, { id }: Attached & { id: string }, status: number, body: unknown) {
  (await server.next('GET', `/v1/sessions/${conversation.id}/pictures/${id}`)).answer(status, body);
}

test('pictures show in a message when the conversation is opened again, and in a message just sent', async () => {
  const first = picture('png', 400, 300);
  const second = picture('png', 640, 480);
  const screenshot = pictureOf('screen.png', first);
  const { server, conversation } = await reopen([
    { kind: 'user', text: 'Look', attachments: [screenshot, { kind: 'text', name: 'notes.txt', size: 8 }] },
    { kind: 'assistant', text: 'A screen.' },
  ]);

  await answerPicture(server, conversation, screenshot, 200, { type: 'image/png', data: base64(first) });
  await until(() => shownFiles(messageSaying('Look'))[0]?.startsWith('picture') === true);
  expect(shownFiles(messageSaying('Look'))).toEqual([`picture: screen.png, data:image/png;base64,${base64(first)}`, 'notes.txt']);

  const user = userEvent.setup();
  await user.upload(screen.getByLabelText('Attach files'), [new File([second], 'second.png')]);
  await until(() => screen.queryByRole('list', { name: 'Attached files' }) !== null);
  screen.getByRole('textbox', { name: 'Message to Claude' }).focus();
  await user.keyboard('And this{Enter}');
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  const sent = pictureOf('second.png', second);
  conversation.add({ kind: 'user', text: 'And this', attachments: [sent] });
  message.answer(200, { session: conversation.summary });
  await answerPicture(server, conversation, sent, 200, { type: 'image/png', data: base64(second) });

  await until(() => shownFiles(messageSaying('And this'))[0]?.startsWith('picture') === true);
  expect(shownFiles(messageSaying('And this'))).toEqual([`picture: second.png, data:image/png;base64,${base64(second)}`]);
});

test("a picture that can't be loaded, or isn't the kind it should be, shows its name instead", async () => {
  const fine = picture('png', 400, 300);
  const gone = pictureOf('gone.png', fine);
  const other = pictureOf('other.png', fine);
  const kept = pictureOf('kept.png', fine);
  const { server, conversation } = await reopen([{ kind: 'user', text: 'Look', attachments: [gone, other, kept] }]);

  await answerPicture(server, conversation, gone, 404, { error: "This picture isn't on the server any more. Its name still shows where it was." });
  await answerPicture(server, conversation, other, 200, { type: 'image/png', data: base64(picture('gif', 400, 300)) });
  await answerPicture(server, conversation, kept, 200, { type: 'image/png', data: base64(fine) });

  await until(() => shownFiles(messageSaying('Look'))[2]?.startsWith('picture') === true);
  await until(() => !shownFiles(messageSaying('Look'))[1]?.includes('loading'));
  expect(shownFiles(messageSaying('Look'))).toEqual([
    "gone.png (couldn't be shown)",
    "other.png (couldn't be shown)",
    `picture: kept.png, data:image/png;base64,${base64(fine)}`,
  ]);
});
