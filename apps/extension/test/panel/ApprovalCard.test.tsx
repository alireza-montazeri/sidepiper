// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { announcementOf, ApprovalCard } from '../../panel/code/ApprovalCard';
import type { Approval } from '../../src/panel/messages';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const DELETE: Approval = { id: 'one', path: 'src/index.html', kind: 'delete', why: 'delete', lines: { added: 0, removed: 12 } };

/** Shows a card for long enough to be read. */
function show(approval: Approval) {
  const shown = render(<ApprovalCard approval={approval} onGone={() => undefined} />);
  vi.advanceTimersByTime(1_000);
  return shown;
}

const card = () => screen.getByRole('region');
const button = (name: string) => within(card()).getByRole('button', { name });

test.each<[string, Partial<Approval>, RegExp[]]>([
  ['a file to delete', {}, [/^Claude wants to delete a file/, /12 lines/, /always asks before.*delete.*can undo/is]],
  ['a new file that can make something run', { kind: 'create', why: 'runs', path: '.vscode/tasks.json', lines: { added: 3, removed: 0 } }, [/^Claude wants to create a file/, /3 lines/, /can make.*run something.*by itself.*look at the change/is]],
  ['a change while the setting is on', { kind: 'change', why: 'setting', lines: { added: 1, removed: 2 } }, [/^Claude wants to change a file/, /1 line added, 2 lines removed/, /chose to be asked before every change/i]],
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
  render(<ApprovalCard approval={DELETE} onGone={() => undefined} />);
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

test('says so when it goes while the keyboard is on it, so that the keyboard can go somewhere', () => {
  const onGone = vi.fn();
  const { unmount } = render(<ApprovalCard approval={DELETE} onGone={onGone} />);
  button('Allow').focus();

  unmount();

  expect(onGone).toHaveBeenCalledOnce();
});
