// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { controlClock, settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { openRemembered, reconnect, shownEntries, untilSame } from './support/onScreen';

afterEach(cleanup);

/** What a screen reader has been given to say, oldest first. */
const announced = () => [...screen.getByRole('log', { name: 'New messages' }).children].map(({ textContent }) => textContent);

test('each finished reply, note and error is announced once, as words without Markdown, and pieces are not', async () => {
  const { conversation } = await openRemembered([]);
  conversation.begin('Count to three');
  conversation.write('**One**, ');
  conversation.write('two and `three`.');
  await until(() => shownEntries().at(-1)?.text === 'One, two and three.');
  expect(announced(), 'not what the user wrote, nor a reply still being written').toEqual([]);

  conversation.end('stopped', { kind: 'note', text: 'Stopped.' });
  conversation.add({ kind: 'error', text: 'Claude stopped unexpectedly. Send your message again.' });
  await until(() => shownEntries().length === 4);

  expect(announced()).toEqual(['Claude: One, two and three.', 'Note: Stopped.', 'Problem: Claude stopped unexpectedly. Send your message again.']);
});

test('a reply in several parts, as with a web search, is announced part by part', async () => {
  const { conversation } = await openRemembered([]);
  conversation.begin('Search for it');
  conversation.write("I'll look that up.");
  conversation.add({ kind: 'assistant', text: "I'll look that up." });
  conversation.write('# Found\n\n- [The page](https://example.com)');
  conversation.end('completed');

  await until(() => shownEntries().length === 3 && screen.queryByRole('button', { name: 'Send' }) !== null);
  expect(announced()).toEqual(["Claude: I'll look that up.", 'Claude: Found\nThe page']);
});

test('nothing is announced when history loads, or when the panel is drawn again', async () => {
  const { conversation } = await openRemembered([
    { kind: 'user', text: 'Hi' },
    { kind: 'assistant', text: 'Hello!' },
    { kind: 'note', text: 'Stopped.' },
  ]);
  expect(announced()).toEqual([]);

  cleanup();
  conversation.begin('And now?');
  conversation.write('Now this.');
  await settle();
  render(<Conversation />);
  await untilSame(conversation);
  expect(announced()).toEqual([]);

  conversation.end('completed');
  await until(() => screen.queryByRole('button', { name: 'Send' }) !== null);
  expect(announced()).toEqual(['Claude: Now this.']);
});

test('a reply of long runs of spaces is announced at once', async () => {
  const { conversation } = await openRemembered([]);
  conversation.begin('Indent it');
  const start = performance.now();
  conversation.end('completed', { kind: 'assistant', text: `${' '.repeat(49_000)}a` });

  await until(() => announced().length === 1);
  expect(announced()).toEqual(['Claude: a']);
  expect(performance.now() - start).toBeLessThan(250);
});

test('many entries that arrive together, as after a reconnect, are announced at once', async () => {
  controlClock();
  const { server, conversation } = await openRemembered([]);
  const reply = '## Part\n\nSome **bold** and *italic* text with `code`.\n\n- one\n- two\n\n'.repeat(150);
  conversation.miss(() => {
    for (let index = 0; index < 800; index++) conversation.add({ kind: 'assistant', text: `Reply ${index}.\n\n${reply}` });
  });
  await reconnect(server);

  const start = performance.now();
  await server.answerLoad(conversation);
  await until(() => announced().length > 0);
  // Reading them all takes about 1,700 ms, and only the newest about 150. The room between keeps a busy computer from failing this.
  expect(performance.now() - start).toBeLessThan(1000);
  expect(announced()).toHaveLength(5);
  expect(announced().at(-1)).toMatch(/^Claude: Reply 799\./);
});
