// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { ConnectScreen } from '../../panel/connect/ConnectScreen';
import * as problems from '../../src/connection/problems';
import type { ConnectForm, Problem } from '../../src/panel/messages';

afterEach(cleanup);

const KEY = 'k'.repeat(43);
const EMPTY_FORM: ConnectForm = { address: '', isConnecting: false, problem: null, canCancel: false };

const addressField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Server address' });
const keyField = () => screen.getByLabelText<HTMLInputElement>('Access key');

test('the address and key can be entered and sent with the keyboard alone', async () => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);

  await user.tab();
  expect(document.activeElement).toBe(addressField());
  await user.keyboard('my-server.com');
  await user.tab();
  expect(document.activeElement).toBe(keyField());
  await user.keyboard(KEY);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Connect' }));
  await user.keyboard('{Enter}');

  expect(fakeVsCode.told).toEqual([{ type: 'connect', address: 'my-server.com', key: KEY }]);
});

test('changing the server starts in the address field, because the button that was pressed is gone', () => {
  render(<ConnectScreen form={{ ...EMPTY_FORM, address: 'https://my-server.com', canCancel: true }} />);

  expect(document.activeElement).toBe(addressField());
});

test('the key is hidden while it is typed', () => {
  render(<ConnectScreen form={EMPTY_FORM} />);

  expect(keyField().type).toBe('password');
});

test('pressing Connect again while it is connecting sends nothing more', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(addressField(), 'my-server.com');
  await user.type(keyField(), `${KEY}{Enter}{Enter}`);

  rerender(<ConnectScreen form={{ ...EMPTY_FORM, isConnecting: true }} />);
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button'));

  expect(fakeVsCode.told).toHaveLength(1);
  expect(screen.getByRole('button').textContent).toBe('Connecting…');
});

/** Every problem that a connection can have, as the extension words it. */
const SERVER = { url: 'https://my-server.com', name: 'my-server.com', warnUnencrypted: false };
const PROBLEMS = Object.entries(problems)
  .filter(([name]) => name !== 'ProblemError')
  .map(([name, describe]) => [name, (describe as (about: object) => Problem)(name.startsWith('address') ? new URL(SERVER.url) : SERVER)] as const);

test.each(PROBLEMS)('a failed attempt (%s) is announced, marks its field, and keeps what was typed', async (_name, problem) => {
  const user = userEvent.setup();
  const { rerender } = render(<ConnectScreen form={EMPTY_FORM} />);
  await user.click(addressField());
  await user.paste('my-server.com');
  await user.click(keyField());
  await user.paste(KEY);
  await user.keyboard('{Enter}');
  rerender(<ConnectScreen form={{ ...EMPTY_FORM, isConnecting: true }} />);
  const alert = screen.getByRole('alert');
  expect(alert.textContent, 'nothing to announce yet').toBe('');

  rerender(<ConnectScreen form={{ ...EMPTY_FORM, problem }} />);

  expect(screen.getByRole('alert'), 'a new element would stay silent in some screen readers').toBe(alert);
  expect(alert.textContent).toContain(problem.summary);
  expect(alert.textContent).toContain(problem.nextStep);
  for (const [name, field] of [['address', addressField()], ['key', keyField()]] as const) {
    expect(field.getAttribute('aria-invalid'), name).toBe(String(problem.field === name));
    expect(field.getAttribute('aria-describedby')?.includes(alert.id) ?? false, name).toBe(problem.field === name);
  }
  expect(addressField().value).toBe('my-server.com');
  expect(keyField().value).toBe(KEY);
});

test('after a failure, the next attempt can be sent and clears the message', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(keyField(), `${KEY}{Enter}`);
  rerender(<ConnectScreen form={{ ...EMPTY_FORM, problem: problems.keyRefused() }} />);

  await user.keyboard('{Enter}');

  expect(fakeVsCode.told).toHaveLength(2);
  expect(screen.getByRole('alert').textContent, 'the same message again is only announced if it was gone before').toBe('');
});

test('what was typed survives hiding the panel, except the key, which is never saved', async () => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(addressField(), 'my-server.com');
  await user.type(keyField(), KEY);

  cleanup();
  expect(JSON.stringify(fakeVsCode.saved)).toContain('my-server.com');
  expect(JSON.stringify(fakeVsCode.saved)).not.toContain('kk');

  render(<ConnectScreen form={EMPTY_FORM} />);
  expect(addressField().value).toBe('my-server.com');
  expect(keyField().value).toBe('');
});

test('a password typed as part of the address is never saved', async () => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);

  await user.type(addressField(), 'https://me:secret@my-server.com/a@b');

  expect(JSON.stringify(fakeVsCode.saved)).not.toContain('secret');
  expect(JSON.stringify(fakeVsCode.saved)).toContain('https://my-server.com/a@b');
});

test('an address left over from another server gives way to the one used last', async () => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(addressField(), 'old-server.com');

  cleanup();
  render(<ConnectScreen form={{ ...EMPTY_FORM, address: 'https://new-server.com' }} />);

  expect(addressField().value).toBe('https://new-server.com');
});

test('with a server to go back to, Cancel goes back', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ConnectScreen form={EMPTY_FORM} />);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

  rerender(<ConnectScreen form={{ ...EMPTY_FORM, canCancel: true }} />);
  screen.getByRole('button', { name: 'Cancel' }).focus();
  await user.keyboard('{Enter}');

  expect(fakeVsCode.told).toEqual([{ type: 'cancelConnect' }]);
});
