// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Markdown } from '../../panel/chat/Markdown';
import { tell } from '../../panel/host';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

/** The real extension behind the panel, with VS Code's "open this address" recorded instead of done. */
async function openWithExtension() {
  return openSidePiper(await startScriptedServer());
}

const LINKS = [
  '[Docs](https://example.com/docs) [Plain](http://example.com) https://example.com/bare www.example.com',
  '',
  '[Script](javascript:alert(1)) [Command](command:workbench.action.openSettings) [Editor](vscode:extension/x) [File](file:///C:/Windows/win.ini) [Mail](mailto:a@example.com)',
  '',
  '![Cat](https://example.com/cat.png) ![Trap](javascript:alert(2))',
].join('\n');

test('only web addresses can be opened, through VS Code, one page for each click', async () => {
  const user = userEvent.setup();
  const running = await openWithExtension();
  render(<Markdown text={LINKS} />);

  const links = screen.getAllByRole('link');
  expect(links.map((link) => ({ name: link.textContent, address: link.title }))).toEqual([
    { name: 'Docs', address: 'https://example.com/docs' },
    { name: 'Plain', address: 'http://example.com/' },
    { name: 'https://example.com/bare', address: 'https://example.com/bare' },
    { name: 'www.example.com', address: 'http://www.example.com/' },
    { name: 'https://example.com/cat.png', address: 'https://example.com/cat.png' },
  ]);
  for (const link of links) await user.click(link);
  // The others are only text, in the paragraph or the picture's description.
  await user.click(screen.getByText(/Script.*Command.*Editor.*File.*Mail/));
  await user.click(screen.getByText(/javascript:alert\(2\)/));

  await until(() => running.opened.length === 5);
  await settle();
  expect(running.opened).toEqual(links.map(({ title }) => title));
});

test('a link opens with Enter, from the keyboard alone', async () => {
  const user = userEvent.setup();
  const running = await openWithExtension();
  render(<Markdown text="See [the docs](https://example.com/docs)." />);

  await user.tab();
  expect(document.activeElement?.textContent).toBe('the docs');
  await user.keyboard('{Enter}');

  await until(() => running.opened.length === 1);
  expect(running.opened).toEqual(['https://example.com/docs']);
});

test('the extension itself refuses any address that is not a web address', async () => {
  const running = await openWithExtension();

  for (const url of ['javascript:alert(1)', 'command:workbench.action.openSettings', 'vscode:extension/x', 'file:///C:/Windows/win.ini', 'not an address']) {
    tell({ type: 'openLink', url });
  }
  tell({ type: 'openLink', url: 'https://example.com/' });

  await until(() => running.opened.length > 0);
  await settle();
  expect(running.opened).toEqual(['https://example.com/']);
});

const CODE = '\tif (a < b) {\n\n\t\treturn "<b>&amp;</b>";\n\t}';

test('Copy puts exactly the code on the clipboard, and says so', async () => {
  const user = userEvent.setup();
  render(<Markdown text={`Try this:\n\n\`\`\`js\n${CODE}\n\`\`\`\n\nOr this:\n\n\`\`\`\nother\n\`\`\``} />);

  const [first] = screen.getAllByRole('button', { name: 'Copy code' });
  await user.click(first ?? document.body);

  expect(await navigator.clipboard.readText()).toBe(CODE);
  expect(screen.getAllByRole('status').map(({ textContent }) => textContent)).toEqual(['Copied.', '']);
});

test('when copying fails, it says so and what to do instead', async () => {
  const user = userEvent.setup();
  render(<Markdown text={'```\nx\n```'} />);
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Not allowed'));

  await user.click(screen.getByRole('button', { name: 'Copy code' }));

  await until(() => screen.getByRole('status').textContent !== '');
  expect(screen.getByRole('status').textContent).toBe("Couldn't copy the code. Select it and press Ctrl+C.");
  expect(fakeVsCode.told).toEqual([]);
});
