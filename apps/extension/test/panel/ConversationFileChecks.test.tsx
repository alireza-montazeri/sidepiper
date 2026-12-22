// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { MAX_SENT_BYTES, MAX_TEXT_BYTES, type Attachment } from '@sidepiper/protocol';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { picture, readPicture } from '../../../../test/support/pictures';
import { Conversation } from '../../panel/chat/Conversation';
import type { PanelMessage } from '../../src/panel/messages';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const attachInput = () => screen.getByLabelText<HTMLInputElement>('Attach files');
/** Each paragraph of what the box says is wrong, as one text. */
const alertText = () => Array.from(screen.getByRole('alert').querySelectorAll('p'), ({ textContent }) => textContent).join(' ');
const ACCEPTED = 'SidePiper can attach PNG, JPEG, GIF and WebP pictures, and text files.';

/** The names in the box, in order. */
function attached(): string[] {
  const list = screen.queryByRole('list', { name: 'Attached files' });
  if (!list) return [];
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.name')?.textContent ?? '');
}

/** Every file the panel handed to the extension, as it will be sent. */
function handedOver(): Attachment[] {
  return fakeVsCode.told.flatMap((message) => (message.type === 'attach' ? message.files : []));
}

/** A picture as handed over: its name, and what its header says it is. */
function describePicture(attachment: Attachment) {
  if (attachment.kind !== 'picture') return { name: attachment.name, kind: 'text' };
  return { name: attachment.name, ...readPicture(Buffer.from(attachment.data, 'base64')) };
}

function file(name: string, contents: string | ArrayLike<number>): File {
  return new File([typeof contents === 'string' ? contents : Uint8Array.from(contents)], name);
}

function utf16(text: string, order: 'le' | 'be'): number[] {
  return Array.from(text).flatMap((letter) => {
    const code = letter.charCodeAt(0);
    return order === 'le' ? [code & 0xff, code >> 8] : [code >> 8, code & 0xff];
  });
}

async function openEmpty() {
  const server = await startScriptedServer();
  await openSidePiper(server);
  render(<Conversation />);
  await until(() => screen.queryByRole('textbox') !== null);
  return userEvent.setup();
}

test('pictures over 2,000 pixels are shrunk to that, as the smaller of PNG and JPEG, and others go as they are', async () => {
  const user = await openEmpty();
  const edge = picture('png', 2000, 1000);

  await user.upload(attachInput(), [
    file('edge.png', edge),
    file('wide.png', picture('png', 2001, 1000)),
    file('screen.png', picture('png', 3000, 2000)),
    file('photo.png', picture('png', 3000, 2000, { size: 3_900_000 })),
  ]);

  await until(() => attached().length === 4);
  expect(handedOver().map(describePicture)).toEqual([
    { name: 'edge.png', kind: 'png', width: 2000, height: 1000 },
    { name: 'wide.png', kind: 'png', width: 2000, height: 1000 },
    { name: 'screen.png', kind: 'png', width: 2000, height: 1333 },
    { name: 'photo.png', kind: 'jpeg', width: 2000, height: 1333 },
  ]);
  expect(handedOver()[0]).toMatchObject({ data: Buffer.from(edge).toString('base64') });
});

test('damaged, cut off and wrongly named files are refused, each saying why, and the others are still attached', async () => {
  const user = await openEmpty();
  const cut = (kind: 'png' | 'jpeg' | 'gif' | 'webp') => picture(kind, 400, 300, { size: 4000 }).subarray(0, 2000);

  await user.upload(attachInput(), [
    file('fine.png', picture('png', 400, 300)),
    file('cut.png', cut('png')),
    file('cut.jpg', cut('jpeg')),
    file('cut.gif', cut('gif')),
    file('cut.webp', cut('webp')),
    file('broken.png', picture('png', 0, 0)),
    file('screenshot.jpg', picture('png', 400, 300)),
    file('notes.png', 'Not a picture at all'),
  ]);

  await until(() => attached().length === 2);
  expect(handedOver().map(describePicture)).toEqual([
    { name: 'fine.png', kind: 'png', width: 400, height: 300 },
    { name: 'screenshot.jpg', kind: 'png', width: 400, height: 300 },
  ]);
  for (const name of ['cut.png', 'cut.jpg', 'cut.gif', 'cut.webp', 'broken.png']) {
    expect(alertText()).toContain(`"${name}" is damaged or cut off, so Claude can't look at it.`);
  }
  expect(alertText()).toContain(`"notes.png" is named like a picture, but it isn't one, or it is damaged.`);
});

test('PDF, Word and iPhone photos are refused, naming the kinds that can be attached', async () => {
  const user = await openEmpty();

  await user.upload(attachInput(), [
    file('report.pdf', '%PDF-1.7\n1 0 obj\n'),
    file('letter.docx', [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]),
    file('IMG_0001.HEIC', [0, 0, 0, 0x18, ...Array.from('ftypheic', (letter) => letter.charCodeAt(0)), 0, 0, 0, 0]),
    file('tool.exe', [0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]),
  ]);

  await until(() => alertText() !== '');
  expect(alertText()).toContain('"report.pdf" is a PDF, which SidePiper can\'t attach.');
  expect(alertText()).toContain('"letter.docx" is a Word document, which SidePiper can\'t attach.');
  expect(alertText()).toContain('"IMG_0001.HEIC" is an iPhone photo in HEIC format, which Claude can\'t look at.');
  expect(alertText()).toContain('"tool.exe" isn\'t a picture or text, so SidePiper can\'t attach it.');
  expect(alertText().split(ACCEPTED)).toHaveLength(5);
  expect(handedOver()).toEqual([]);
});

test('ten files can go with one message, and the files past that are refused', async () => {
  const user = await openEmpty();
  const names = Array.from('abcdefghijkl', (letter) => `${letter}.txt`);

  await user.upload(attachInput(), names.slice(0, 9).map((name) => file(name, name)));
  await until(() => attached().length === 9);
  await user.upload(attachInput(), names.slice(9).map((name) => file(name, name)));

  await until(() => attached().length === 10);
  expect(attached()).toEqual(names.slice(0, 10));
  expect(alertText()).toContain('You can attach up to 10 files to one message, so "k.txt" and "l.txt" weren\'t attached.');
});

test('a second attach that the panel counts before the extension has heard of the first names the files past ten that were left out', async () => {
  const user = await openEmpty();
  const names = Array.from('abcdefghijkl', (letter) => `${letter}.txt`);
  // VS Code passes messages on later, so the panel may count the files attached before without the newest ones.
  const deliver = fakeVsCode.deliver;
  const held: PanelMessage[] = [];
  fakeVsCode.deliver = (message) => (message.type === 'attach' ? held.push(message) : deliver?.(message));

  await user.upload(attachInput(), names.slice(0, 9).map((name) => file(name, name)));
  await until(() => held.length === 1);
  await user.upload(attachInput(), names.slice(9).map((name) => file(name, name)));
  await until(() => held.length === 2);
  fakeVsCode.deliver = deliver;
  for (const message of held) deliver?.(message);

  await until(() => attached().length === 10);
  expect(attached()).toEqual(names.slice(0, 10));
  expect(alertText()).toBe('You can attach up to 10 files to one message, so "k.txt" and "l.txt" weren\'t attached. You can fix this yourself. Send them in another message.');
});

test('a picture is kept as the extension checked it, and one that is not the picture it says is refused by name, not dropped', async () => {
  const server = await startScriptedServer();
  const running = await openSidePiper(server);
  render(<Conversation />);
  await until(() => screen.queryByRole('textbox') !== null);
  const png = Buffer.from(picture('png', 400, 300)).toString('base64');

  running.sidePiper.receive({
    type: 'attach',
    mode: 'chat',
    key: 'new',
    files: [
      // Node.js reads base64 with line breaks in it, but the panel takes only the letters of base64.
      { kind: 'picture', name: 'loose.png', type: 'image/png', data: png.replaceAll(/.{4}/g, '$&\r\n') },
      { kind: 'picture', name: 'other.png', type: 'image/png', data: Buffer.from(picture('gif', 40, 30)).toString('base64') },
    ],
  });

  await until(() => attached().length > 0 && alertText() !== '');
  expect(attached()).toEqual(['loose.png']);
  expect(screen.getByRole('list', { name: 'Attached files' }).querySelector('img')?.src).toBe(`data:image/png;base64,${png}`);
  expect(alertText()).toBe('"other.png" isn\'t the picture it says it is, so it wasn\'t attached. You can fix this yourself. Attach it again, or a screenshot of it.');
});

test('attached text can be 500 KB in all, and a file past that is refused', async () => {
  const user = await openEmpty();

  await user.upload(attachInput(), [file('big.txt', 'a'.repeat(MAX_TEXT_BYTES + 1))]);
  await until(() => alertText() !== '');
  expect(alertText()).toContain('"big.txt" is too long to send. You can fix this yourself. The limit is 500 KB of text for one message');
  await user.upload(attachInput(), [file('most.txt', 'a'.repeat(MAX_TEXT_BYTES - 1))]);
  await until(() => attached().length === 1);
  await user.upload(attachInput(), [file('two-bytes.txt', 'é')]);
  await until(() => alertText().includes('two-bytes.txt'));
  await user.upload(attachInput(), [file('one-byte.txt', 'b')]);

  await until(() => attached().length === 2);
  expect(attached()).toEqual(['most.txt', 'one-byte.txt']);
  expect(alertText()).not.toContain('two-bytes.txt');
  await user.upload(attachInput(), [file('two-bytes.txt', 'é')]);
  await until(() => alertText().includes('two-bytes.txt'));
  expect(alertText()).toContain('"two-bytes.txt" would make this message too long. You can fix this yourself. The limit is 500 KB of text');
});

test('a message can carry 22 MB as sent, with pictures counted a third larger than their files', async () => {
  const user = await openEmpty();
  const most = (MAX_SENT_BYTES / 4) * 3;

  await user.upload(attachInput(), [file('huge.png', picture('png', 1000, 1000, { size: most + 1 }))]);
  await until(() => alertText() !== '');
  expect(alertText()).toContain('"huge.png" is too big to send. You can fix this yourself. The limit is 22 MB for one message, and pictures count a third more than their file size.');
  await user.upload(attachInput(), [file('big.png', picture('png', 1000, 1000, { size: most }))]);
  await until(() => attached().length === 1);
  await user.upload(attachInput(), [file('note.txt', 'a')]);

  await until(() => alertText().includes('note.txt'));
  expect(alertText()).toContain('"note.txt" would make this message too big to send. You can fix this yourself. The limit is 22 MB for one message');
  expect(attached()).toEqual(['big.png']);
}, 120_000);

test('a file larger than 50 MB is refused by its size alone, before any of it is read', async () => {
  const user = await openEmpty();
  /** Says it holds 4 GB, and counts every way of reading it. */
  class HugeFile extends File {
    reads = 0;
    override get size() {
      return 4 * 1024 ** 3;
    }
    override arrayBuffer() {
      this.reads += 1;
      return super.arrayBuffer();
    }
    override text() {
      this.reads += 1;
      return super.text();
    }
    override stream() {
      this.reads += 1;
      return super.stream();
    }
    override slice(...args: Parameters<File['slice']>) {
      this.reads += 1;
      return super.slice(...args);
    }
  }
  const huge = new HugeFile([picture('png', 400, 300)], 'film.png');

  await user.upload(attachInput(), [huge, file('notes.txt', 'Buy milk')]);

  // Both are done once anything is attached, because files are read one after the other.
  await until(() => attached().length > 0);
  expect(alertText()).toBe('"film.png" is too big to attach. You can fix this yourself. SidePiper reads files of up to 50 MB. Attach a smaller file, or a screenshot of it.');
  expect(huge.reads).toBe(0);
  expect(attached()).toEqual(['notes.txt']);
});

test('a name is cut to 100 letters, keeping its ending, and letters that could mislead Claude are replaced', async () => {
  const user = await openEmpty();
  const fits = `${'n'.repeat(96)}.txt`;

  await user.upload(attachInput(), [file(fits, 'A'), file(`${'m'.repeat(97)}.txt`, 'B'), file('say "hi"‮.txt', 'C')]);

  await until(() => attached().length === 3);
  expect(attached()).toEqual([fits, `${'m'.repeat(95)}….txt`, 'say _hi__.txt']);
});

test('text files may be UTF-8 or UTF-16, and anything else is read as Windows Western text', async () => {
  const user = await openEmpty();

  await user.upload(attachInput(), [
    file('marked.txt', [0xef, 0xbb, 0xbf, ...new TextEncoder().encode('naïve')]),
    file('little.txt', [0xff, 0xfe, ...utf16('Grüße', 'le')]),
    file('big.txt', [0xfe, 0xff, ...utf16('Grüße', 'be')]),
    file('unmarked.txt', utf16('plain', 'le')),
    file('excel.csv', [0x43, 0x61, 0x66, 0xe9, 0x3b, 0x80]),
  ]);

  await until(() => attached().length === 5);
  expect(handedOver().map((attachment) => (attachment.kind === 'text' ? attachment.text : null))).toEqual(['naïve', 'Grüße', 'Grüße', 'plain', 'Café;€']);
});
