// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { announcementOf, ApprovalCard } from '../../panel/code/ApprovalCard';
import type { Approval, FileApproval } from '../../src/panel/messages';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const DELETE: FileApproval = { id: 'one', path: 'src/index.html', kind: 'delete', why: 'delete', lines: { added: 0, removed: 12 } };

/** Shows a card for long enough to be read. */
function show(approval: Approval) {
  const shown = render(<ApprovalCard approval={approval} onGone={() => undefined} isConnected />);
  vi.advanceTimersByTime(1_000);
  return shown;
}

const card = () => screen.getByRole('region');
const button = (name: string) => within(card()).getByRole('button', { name });

test.each<[string, Partial<FileApproval>, RegExp[]]>([
  ['a file to delete', {}, [/^Claude wants to delete a file/, /12 lines/, /always asks before.*delete.*can undo/is]],
  ['a new file that can make something run', { kind: 'create', why: 'runs', path: '.vscode/tasks.json', lines: { added: 3, removed: 0 } }, [/^Claude wants to create a file/, /3 lines/, /can make.*run something.*by itself.*look at the change/is]],
  ['a change while the setting is on', { kind: 'change', why: 'setting', lines: { added: 1, removed: 2 } }, [/^Claude wants to change a file/, /1 line added, 2 lines removed/, /You chose Manual accept, so every change asks first/]],
  ['a picture', { lines: 'notText' }, [/isn't text/i]],
  ['other line endings', { kind: 'change', why: 'setting', lines: 'endings' }, [/only.*line endings/i]],
])('says in plain words what Claude wants, and why SidePiper asks: %s', (_, details, said) => {
  show({ ...DELETE, ...details });

  for (const words of said) expect(card().textContent).toMatch(words);
  expect(within(card()).getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['View change', "Don't allow", 'Allow']);
});

test('works with the keyboard alone, and looking comes before deciding', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  show(DELETE);

  await user.tab();
  expect(document.activeElement).toBe(button('View change'));
  await user.keyboard('{Enter}');
  await user.tab();
  expect(document.activeElement).toBe(button("Don't allow"));
  await user.tab();
  await user.keyboard(' ');

  expect(fakeVsCode.told).toEqual([{ type: 'viewApproval', id: 'one' }, { type: 'answerApproval', id: 'one', isAllowed: true }]);
});

test('an answer goes out once, also after a double click', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  show(DELETE);

  await user.dblClick(button("Don't allow"));
  await user.click(button('Allow'));

  expect(fakeVsCode.told).toEqual([{ type: 'answerApproval', id: 'one', isAllowed: false }]);
});

test('a click meant for something else, just as the card appears, or the second one of a double click, is no answer', () => {
  render(<ApprovalCard approval={DELETE} onGone={() => undefined} isConnected />);
  fireEvent.click(button('Allow'), { detail: 1 });
  vi.advanceTimersByTime(1_000);
  fireEvent.click(button('Allow'), { detail: 2 });

  expect(fakeVsCode.told).toEqual([]);
});

test('a long path is there in full, and characters that would make it look like another one show as codes, also when it is announced', () => {
  const folder = 'a-very-long-folder-name/'.repeat(12);
  const approval = { ...DELETE, path: `${folder}photo\u202Egnp.exe` };
  show(approval);

  expect(within(card()).getByText((_, element) => element?.tagName === 'CODE').textContent).toBe(`${folder}photo\\u{202e}gnp.exe`);
  expect(announcementOf(approval)).toContain(`${folder}photo\\u{202e}gnp.exe.`);
});

test.each([
  ['a joiner that shows as nothing', 'photo\u034F.png', 'photo\\u{34f}.png'],
  ['a variation selector after a letter', 'photo\uFE00.png', 'photo\\u{fe00}.png'],
  ['a soft hyphen', 'pass\u00ADwords.txt', 'pass\\u{ad}words.txt'],
  ['a letter that only fills space', '\u3164notes.txt', '\\u{3164}notes.txt'],
  ['a Braille blank', 'my\u2800notes.txt', 'my\\u{2800}notes.txt'],
  ['tags after a letter, which can spell a hidden message', 'photo\u{e0068}\u{e0069}.png', 'photo\\u{e0068}\\u{e0069}.png'],
  ['tags after a flag that spell no flag', '\u{1f3f4}\u{e0068}\u{e0069}\u{e007f}.png', '\u{1f3f4}\\u{e0068}\\u{e0069}\\u{e007f}.png'],
  ['the joiners and selectors that emojis need, which stay', '👩‍👩‍👧 ❤️ 🏴󠁧󠁢󠁳󠁣󠁴󠁿.txt', '👩‍👩‍👧 ❤️ 🏴󠁧󠁢󠁳󠁣󠁴󠁿.txt'],
])('a path with %s shows as it is, with a code for each character that shows as nothing', (_, path, shown) => {
  const approval = { ...DELETE, path };
  show(approval);

  expect(within(card()).getByText((_, element) => element?.tagName === 'CODE').textContent).toBe(shown);
  expect(announcementOf(approval)).toContain(`${shown}.`);
});

test('says so when it goes while the keyboard is on it, so that the keyboard can go somewhere', () => {
  const onGone = vi.fn();
  const { unmount } = render(<ApprovalCard approval={DELETE} onGone={onGone} isConnected />);
  button('Allow').focus();

  unmount();

  expect(onGone).toHaveBeenCalledOnce();
});

const RUN: Approval = { id: 'two', kind: 'run', command: 'npm test', seconds: 180 };
const START: Approval = { id: 'three', kind: 'start', command: 'npm run dev', seconds: null };

/** The command as the card shows it, with the words a screen reader hears for spaces that would otherwise not show. */
const shownCommand = () => within(card()).getByText((_, element) => element?.tagName === 'BDO');

test.each<[string, Approval, RegExp[]]>([
  ['a command', RUN, [/^Claude wants to run a command/, /until it finishes, for at most 3 minutes/]],
  ['a command with a long time limit', { ...RUN, seconds: 900 }, [/for at most 15 minutes/]],
  ['a command with a short one', { ...RUN, seconds: 45 }, [/for at most 45 seconds/]],
  ['an app', START, [/^Claude wants to start an app/, /keeps running after Claude's answer, until you or Claude stop it, or VS Code closes/]],
])('says in plain words what %s does, what it can do, and that Undo doesn\'t cover it, with the choices after the command', (_, approval, said) => {
  show(approval);

  for (const words of said) expect(card().textContent).toMatch(words);
  expect(card().textContent).toMatch(/can change anything in your project and on your computer, also by running files that Claude just wrote.*Undo doesn't cover it/s);
  expect(card().textContent).toMatch(/for this conversation.*exactly this.*again without asking.*until VS Code closes/is);
  expect(within(card()).getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Allow once', 'Allow for this conversation', "Don't allow"]);
  expect(shownCommand().compareDocumentPosition(button('Allow once')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('a command of the greatest length is there in full, left to right as it runs, with nothing cut or hidden', () => {
  const command = `echo ${'a'.repeat(998)} ${'שלום '.repeat(199)}x`;
  expect(command).toHaveLength(2_000);
  show({ ...RUN, command });

  expect(shownCommand().textContent).toBe(command);
  expect(shownCommand().getAttribute('dir')).toBe('ltr');
  expect(shownCommand().closest('.command')).not.toBeNull();
});

test('quotes and characters that mean something in a web page show as they are', () => {
  const command = `echo "<script>alert('&amp;')</script>" > index.html && type index.html`;
  show({ ...RUN, command });

  expect(shownCommand().textContent).toBe(command);
  expect(card().querySelector('script')).toBeNull();
});

test('spaces that wouldn\'t show, several in a row or at either end, are marked, and a screen reader says how many', () => {
  show({ ...RUN, command: ' echo a     b ' });

  const marks = [...shownCommand().querySelectorAll('.spaces')];
  expect(marks.map((mark) => mark.getAttribute('aria-hidden'))).toEqual(['true', 'true', 'true']);
  expect(marks.map((mark) => mark.textContent)).toEqual(['␣', '␣␣␣␣␣', '␣']);
  expect([...shownCommand().querySelectorAll('.visually-hidden')].map((words) => words.textContent)).toEqual(['1 space', '5 spaces', '1 space']);
  expect(shownCommand().textContent.replace(/\d+ spaces?/g, '')).toBe('␣echo a␣␣␣␣␣b␣');
});

test('a command can be answered with the keyboard alone, and each answer goes out as it was meant', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  for (const [presses, told] of [
    [1, { isAllowed: true }],
    [2, { isAllowed: true, forConversation: true }],
    [3, { isAllowed: false }],
  ] as const) {
    show(RUN);
    for (let press = 0; press < presses; press += 1) await user.tab();
    await user.keyboard('{Enter}');
    cleanup();
    expect(fakeVsCode.told.at(-1)).toEqual({ type: 'answerApproval', id: 'two', ...told });
  }
});

test('what a screen reader says when a command is asked about names the command as the card shows it, and the choices', () => {
  expect(announcementOf(RUN)).toBe("Claude wants to run a command: npm test. Choose Allow once, Allow for this conversation or Don't allow, above the message box.");
  expect(announcementOf(START)).toBe("Claude wants to start an app: npm run dev. Choose Allow once, Allow for this conversation or Don't allow, above the message box.");
});

/** What a screen reader says about the element, besides its name. */
const descriptionOf = (element: HTMLElement) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();

test.each<[string, Approval, string[]]>([
  ['a file', DELETE, ["Don't allow", 'Allow']],
  ['a command', RUN, ['Allow once', 'Allow for this conversation', "Don't allow"]],
])('while SidePiper is not connected, the card for %s stays, can\'t be answered by mouse or keyboard, and says why, until the connection is back', async (_, approval, answers) => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { rerender } = render(<ApprovalCard approval={approval} onGone={() => undefined} isConnected={false} />);
  vi.advanceTimersByTime(1_000);
  const WHY = 'You can answer once SidePiper is connected again.';

  expect(card().textContent).toContain(WHY);
  for (const name of answers) {
    expect(button(name).getAttribute('aria-disabled')).toBe('true');
    expect(descriptionOf(button(name))).toBe(WHY);
    await user.click(button(name));
    button(name).focus();
    await user.keyboard('{Enter}');
  }
  expect(fakeVsCode.told).toEqual([]);

  rerender(<ApprovalCard approval={approval} onGone={() => undefined} isConnected />);
  expect(card().textContent).not.toContain(WHY);
  expect(descriptionOf(button(answers[0] ?? ''))).toBe('');
  await user.click(button(answers[0] ?? ''));
  expect(fakeVsCode.told).toEqual([{ type: 'answerApproval', id: approval.id, isAllowed: approval.kind !== 'delete' }]);
});
