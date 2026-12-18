// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { Markdown } from '../../panel/chat/Markdown';

afterEach(cleanup);

test('each kind of Markdown is drawn as what it is', () => {
  render(
    <Markdown
      text={[
        '# Title',
        '## Part',
        'Some **bold**, *italic*, ~~gone~~ and `code`.',
        'A second line.',
        '',
        '1. one',
        '2. two',
        '',
        '- [x] done',
        '- [ ] todo',
        '',
        '> quoted',
        '',
        '| Name | Size |',
        '|:-|-:|',
        '| a | 1 |',
        '',
        '```ts',
        'const a = 1;',
        '```',
        '',
        '---',
      ].join('\n')}
    />,
  );

  expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Title');
  expect(screen.getByRole('heading', { level: 4 }).textContent).toBe('Part');
  expect(screen.getByText('bold').tagName).toBe('STRONG');
  expect(screen.getByText('italic').tagName).toBe('EM');
  expect(screen.getByText('gone').tagName).toBe('DEL');
  expect(screen.getByText('code').tagName).toBe('CODE');
  expect(screen.getByText('bold').closest('p')?.querySelector('br'), 'a single new line starts a new line').not.toBeNull();
  const lists = screen.getAllByRole('list').map((list) => ({
    kind: list.tagName,
    items: within(list).getAllByRole('listitem').map(({ textContent }) => textContent),
    boxes: within(list).queryAllByRole<HTMLInputElement>('checkbox').map(({ checked, disabled }) => ({ checked, disabled })),
  }));
  expect(lists).toEqual([
    { kind: 'OL', items: ['one', 'two'], boxes: [] },
    {
      kind: 'UL',
      items: ['done', 'todo'],
      boxes: [
        { checked: true, disabled: true },
        { checked: false, disabled: true },
      ],
    },
  ]);
  expect(screen.getByText('quoted').closest('blockquote')).not.toBeNull();
  expect(screen.getAllByRole('columnheader').map(({ textContent }) => textContent)).toEqual(['Name', 'Size']);
  expect(screen.getAllByRole('cell').map(({ textContent }) => textContent)).toEqual(['a', '1']);
  expect(screen.getByText('const a = 1;').closest('pre')).not.toBeNull();
  expect(screen.getByRole('separator')).toBeDefined();
});

test('wide tables and code scroll in their own box, which the keyboard can reach', () => {
  render(<Markdown text={['| a | b |', '|-|-|', '| 1 | 2 |', '', '```', 'x', '```'].join('\n')} />);

  const table = screen.getByRole('table').parentElement;
  const code = screen.getByText('x').closest('pre');
  expect(table?.className).toContain('scroll-box');
  expect(table?.tabIndex).toBe(0);
  expect(code?.tabIndex).toBe(0);
});

const HARMFUL = [
  '<script>alert(1)</script>',
  '',
  '<img src="https://example.com/x.png" onerror="alert(2)">',
  '',
  'Inline <b>bold</b>, <iframe src="https://example.com"></iframe> and <a href="https://example.com">a link</a>.',
  '',
  '<div onclick="alert(3)">',
  'Click me',
  '</div>',
  '',
  '<style>body { display: none }</style>',
  '',
  '<svg onload="alert(4)"></svg>',
].join('\n');

/** Anything that would show that Claude's HTML became an element. */
const FROM_CLAUDE = 'script, img, iframe, a, b, style, svg, object, embed, form, link, meta, [onclick], [onerror], [onload], [src], [href]';

test('HTML and scripts from Claude show as the text they are, and never become elements', () => {
  const { container } = render(<Markdown text={HARMFUL} />);

  expect(container.querySelectorAll(FROM_CLAUDE)).toHaveLength(0);
  for (const piece of ['<script>alert(1)</script>', 'onerror="alert(2)"', '<b>bold</b>', '<a href="https://example.com">a link</a>', '<style>']) {
    expect(container.textContent).toContain(piece);
  }
});

test('escaped characters show as the characters they stand for, except inside code', () => {
  const { container } = render(<Markdown text={"a &lt; b &amp;&amp; c &gt; d &copy; 2026 &#8212; and `&lt;tag&gt;`"} />);

  expect(container.textContent).toBe('a < b && c > d © 2026 — and &lt;tag&gt;');
  expect(container.querySelectorAll('p *:not(code)'), 'only text, and the code').toHaveLength(0);
});

test('an image shows as its description and its address, and is never loaded', () => {
  const { container } = render(<Markdown text={'![A cat on a mat](https://example.com/cat.png)\n\n![](https://example.com/dog.png)'} />);

  expect(container.querySelectorAll('img, picture, source, [src]')).toHaveLength(0);
  expect(container.textContent).toContain('Image: A cat on a mat');
  expect(container.textContent).toContain('https://example.com/cat.png');
  expect(container.textContent).toContain('Image: no description');
});

test('a reply that is still being written looks reasonable at every point', () => {
  const full = ['# Plan', '', '- **First** step', '- `second`', '', '```js', 'if (a < b) {', '  run();', '}', '```', '', '| x | y |', '|-|-|', '| 1 | 2 |', '', HARMFUL].join(
    '\n',
  );
  const { container, rerender } = render(<Markdown text="" />);

  for (let end = 1; end <= full.length; end += 3) {
    rerender(<Markdown text={full.slice(0, end)} />);
    expect(container.querySelectorAll(FROM_CLAUDE)).toHaveLength(0);
  }
  rerender(<Markdown text={'```js\nif (a < b) {\n  ru'} />);
  expect(container.querySelector('pre code')?.textContent).toBe('if (a < b) {\n  ru');
});

const nested = (depth: number) => Array.from({ length: depth }, (_line, level) => `${'  '.repeat(level)}- x`).join('\n');

test.each([
  ['3,000 quote marks', '>'.repeat(3000) + ' deep'],
  ['5,000 dashes on one line', '- '.repeat(5000) + 'deep'],
  ['5,000 numbers on one line', '1. '.repeat(5000) + 'deep'],
  ['a list nested 100 deep', nested(100)],
])('a reply nested too deeply (%s) shows as plain text, and the next reply is unaffected', (_description, text) => {
  render(
    <>
      <Markdown text={text} />
      <Markdown text="Still **fine**" />
    </>,
  );

  expect(screen.getByText((_content, element) => element?.textContent === text && element.tagName === 'P')).toBeDefined();
  expect(screen.getByText('fine').tagName).toBe('STRONG');
});

test('a reply longer than 50,000 characters shows as plain text', () => {
  const text = 'Some **bold** words.\n\n'.repeat(2300);

  render(<Markdown text={text} />);

  expect(screen.getByText((_content, element) => element?.textContent === text && element.tagName === 'P')).toBeDefined();
});

/** Far longer than drawing these takes on a slow computer, and far shorter than the seconds they took to read before. */
const AT_ONCE_MS = 250;

function drawTimed(text: string) {
  const start = performance.now();
  const drawn = render(<Markdown text={text} />);
  return { ...drawn, ms: performance.now() - start };
}

test('a list nested by indentation alone, one mark on each line, shows as plain text at once', () => {
  const text = Array.from({ length: 440 }, (_line, level) => `${'\t'.repeat(level)}- x`).join('\n');

  const { ms } = drawTimed(text);

  expect(screen.getByText((_content, element) => element?.textContent === text && element.tagName === 'P')).toBeDefined();
  expect(ms).toBeLessThan(AT_ONCE_MS);
});

test.each([
  ['thousands of openings and one closing mark', '*a '.repeat(7000) + 'b*'],
  ['emphasis nested thousands deep', '*a '.repeat(2500) + 'b' + ' c*'.repeat(2500)],
  ['strikethrough nested thousands deep', '~~a '.repeat(3000) + 'b' + ' c~~'.repeat(3000)],
])('a reply built to keep the reader busy (%s) shows its marks as written, at once', (_description, text) => {
  const { container, ms } = drawTimed(text);

  expect(container.querySelectorAll('em, strong, del')).toHaveLength(0);
  expect(container.textContent).toBe(text);
  expect(ms).toBeLessThan(AT_ONCE_MS);
});

test.each([
  ['lines that are not indented', '- a\n' + 'b\n'.repeat(20_000)],
  ['indented lines', '- a\n' + '  line\n'.repeat(12_000)],
])('a list item followed by thousands of %s is drawn at once', (_description, text) => {
  const { container, ms } = drawTimed(text);

  expect(container.textContent).toContain('a');
  expect(ms).toBeLessThan(AT_ONCE_MS);
});
