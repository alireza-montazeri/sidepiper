// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { picture } from '../../../../test/support/pictures';
import { Conversation } from '../../panel/chat/Conversation';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const attachInput = () => screen.getByLabelText<HTMLInputElement>('Attach files');
const alertText = () => screen.getByRole('alert').textContent;
const filesSaid = () => screen.getByRole('status', { name: 'Files' }).textContent;

/** Each attached file as the box shows it: its name, and whether it shows as a small picture. */
function attached(): { name: string; isPicture: boolean }[] {
  const list = screen.queryByRole('list', { name: 'Attached files' });
  if (!list) return [];
  return within(list)
    .getAllByRole('listitem')
    .map((item) => ({ name: item.querySelector('.name')?.textContent ?? '', isPicture: item.querySelector('img')?.src.startsWith('data:image/') === true }));
}

function pngFile(name: string): File {
  return new File([picture('png', 400, 300)], name, { type: 'image/png' });
}

function textFile(name: string, text: string): File {
  return new File([text], name, { type: 'text/plain' });
}

/** What the system's clipboard holds, as the browser hands it over. */
function clipboard({ text = '', files = [] }: { text?: string; files?: File[] }) {
  return {
    files,
    types: [...(text === '' ? [] : ['text/plain']), ...(files.length > 0 ? ['Files'] : [])],
    getData: (type: string) => (type === 'text/plain' ? text : ''),
  };
}

/** What is dropped, as the browser hands it over. A folder comes as a file that can't be read. */
function dropped(entries: { file: File; isFolder?: boolean }[]) {
  return {
    files: entries.map(({ file }) => file),
    types: ['Files'],
    items: entries.map(({ file, isFolder = false }) => ({ kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: isFolder, name: file.name }) })),
  };
}

async function openEmpty() {
  const server = await startScriptedServer();
  const running = await openSidePiper(server);
  render(<Conversation />);
  await until(() => screen.queryByRole('textbox') !== null);
  return { server, running };
}

test('the Attach button adds pictures and text files, each shown small or by its name, and Remove works with the keyboard', async () => {
  const user = userEvent.setup();
  await openEmpty();

  await user.upload(attachInput(), [pngFile('screen.png'), textFile('notes.txt', 'Buy milk')]);

  await until(() => attached().length === 2);
  expect(attached()).toEqual([
    { name: 'screen.png', isPicture: true },
    { name: 'notes.txt', isPicture: false },
  ]);
  expect(filesSaid()).toBe('Added screen.png and notes.txt.');
  screen.getByRole('button', { name: 'Remove screen.png' }).focus();
  await user.keyboard('{Enter}');
  await until(() => attached().length === 1);
  expect(filesSaid()).toBe('Removed screen.png.');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove notes.txt' }));
  await user.keyboard('{Enter}');
  await until(() => attached().length === 0);
  expect(document.activeElement, 'back to writing').toBe(messageBox());
});

test('pasting a picture adds it, but a picture that comes with text, as copied from Excel or Word, pastes the text', async () => {
  await openEmpty();
  messageBox().focus();

  fireEvent.paste(messageBox(), { clipboardData: clipboard({ files: [pngFile('image.png')] }) });
  await until(() => attached().length === 1);
  const isLeftToTheBox = fireEvent.paste(messageBox(), { clipboardData: clipboard({ text: 'A1\tB1', files: [pngFile('cells.png')] }) });

  expect(isLeftToTheBox).toBe(true);
  await settle();
  expect(attached()).toEqual([{ name: 'image.png', isPicture: true }]);
});

test('files can be dropped on the message box, and a folder is refused with what to do', async () => {
  await openEmpty();

  const isAccepted = !fireEvent.dragOver(messageBox(), { dataTransfer: dropped([{ file: textFile('a.txt', 'A') }]) });
  fireEvent.drop(messageBox(), { dataTransfer: dropped([{ file: textFile('a.txt', 'A') }, { file: new File([], 'Photos'), isFolder: true }]) });

  expect(isAccepted).toBe(true);
  await until(() => attached().length === 1);
  expect(attached()).toEqual([{ name: 'a.txt', isPicture: false }]);
  expect(alertText()).toMatch(/"Photos" is a folder\..*Attach the files in it instead\./);
  expect(screen.getByText(/hold Shift/i)).toBeDefined();
  expect(fakeVsCode.told.filter(({ type }) => type === 'attach')).toHaveLength(1);
});

test('a file that usually holds passwords is attached with a warning, which stays until it is removed', async () => {
  const user = userEvent.setup();
  await openEmpty();
  const warning = () => screen.getByRole('status', { name: 'Warning' }).textContent;

  await user.upload(attachInput(), [textFile('notes.txt', 'Buy milk')]);
  await until(() => attached().length === 1);
  expect(warning()).toBe('');

  await user.upload(attachInput(), [textFile('.env', 'KEY=1')]);
  await until(() => attached().length === 2);
  expect(warning()).toMatch(/^\.env usually holds passwords or keys\..*Claude and your server get it.*Remove it/);
  await user.upload(attachInput(), [textFile('id_rsa', 'KEY')]);
  await until(() => attached().length === 3);
  expect(warning()).toMatch(/^\.env and id_rsa usually hold passwords or keys\..*Remove them/);
  cleanup();
  render(<Conversation />);
  await until(() => attached().length === 3);
  expect(warning(), 'also when the panel is drawn again').toMatch(/^\.env and id_rsa/);
  await user.type(messageBox(), 'What is wrong here?');
  // The user may mean it.
  await until(() => screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled') === 'false');

  await user.click(screen.getByRole('button', { name: 'Remove .env' }));
  await user.click(screen.getByRole('button', { name: 'Remove id_rsa' }));
  await until(() => attached().length === 1);
  expect(warning()).toBe('');
});
