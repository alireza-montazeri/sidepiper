// @vitest-environment jsdom
import { fakeVsCode } from './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { ConnectScreen } from '../../panel/connect/ConnectScreen';
import * as problems from '../../src/connection/problems';
import type { ServerAddress } from '../../src/connection/serverAddress';
import type { ConnectForm, Problem } from '../../src/panel/messages';

afterEach(cleanup);

const ADDRESS = 'alex@my-server.com';
/** The only place whose server needs its access key typed. */
const HERE = 'localhost:8765';
const KEY = 'k'.repeat(43);
const EMPTY_FORM: ConnectForm = { address: '', isConnecting: false, problem: null, canCancel: false };

const addressField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Server address' });
const keyField = () => screen.getByLabelText<HTMLInputElement>('Access key');

test('a server elsewhere needs only its address, entered and sent with the keyboard alone', async () => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);

  await user.tab();
  expect(document.activeElement).toBe(addressField());
  await user.keyboard(ADDRESS);
  expect(screen.queryByLabelText('Access key')).toBeNull();
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Connect' }));
  await user.keyboard('{Enter}');

  expect(fakeVsCode.told).toEqual([{ type: 'connect', address: ADDRESS, key: null }]);
});

test('a server on this computer needs its access key as well, with the keyboard alone', async () => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);

  await user.tab();
  expect(document.activeElement).toBe(addressField());
  await user.keyboard(HERE);
  await user.tab();
  expect(document.activeElement).toBe(keyField());
  await user.keyboard(KEY);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Connect' }));
  await user.keyboard('{Enter}');

  expect(fakeVsCode.told).toEqual([{ type: 'connect', address: HERE, key: KEY }]);
});

test('changing the server starts in the address field, because the button that was pressed is gone', () => {
  render(<ConnectScreen form={{ ...EMPTY_FORM, address: ADDRESS, canCancel: true }} />);

  expect(document.activeElement).toBe(addressField());
});

test('the key is hidden while it is typed', () => {
  render(<ConnectScreen form={{ ...EMPTY_FORM, address: HERE }} />);

  expect(keyField().type).toBe('password');
});

test('pressing Connect again while it is connecting sends nothing more', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(addressField(), `${ADDRESS}{Enter}{Enter}`);

  rerender(<ConnectScreen form={{ ...EMPTY_FORM, isConnecting: true }} />);
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button'));

  expect(fakeVsCode.told).toHaveLength(1);
  expect(screen.getByRole('button').textContent).toBe('Connecting…');
});

/** Every problem that a connection can have, as the extension words it. */
const SERVER: ServerAddress = { address: ADDRESS, name: ADDRESS, ssh: { destination: ADDRESS, port: null } };
const PROBLEMS = Object.entries(problems)
  .filter(([name]) => name !== 'ProblemError')
  .map(([name, describe]) => [name, (describe as (server: ServerAddress) => Problem)(SERVER)] as const);

test.each(PROBLEMS)('a failed attempt (%s) is announced, marks its field, and keeps what was typed', async (_name, problem) => {
  const user = userEvent.setup();
  const { rerender } = render(<ConnectScreen form={EMPTY_FORM} />);
  await user.click(addressField());
  await user.paste(HERE);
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
  expect(addressField().value).toBe(HERE);
  expect(keyField().value).toBe(KEY);
});

test('after a failure, the next attempt can be sent and clears the message', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(addressField(), `${ADDRESS}{Enter}`);
  rerender(<ConnectScreen form={{ ...EMPTY_FORM, problem: problems.sshSignInRefused(SERVER) }} />);

  await user.keyboard('{Enter}');

  expect(fakeVsCode.told).toHaveLength(2);
  expect(screen.getByRole('alert').textContent, 'the same message again is only announced if it was gone before').toBe('');
});

test('what was typed survives hiding the panel, except the key, which is never saved', async () => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(addressField(), HERE);
  await user.type(keyField(), KEY);

  cleanup();
  expect(JSON.stringify(fakeVsCode.saved)).toContain(HERE);
  expect(JSON.stringify(fakeVsCode.saved)).not.toContain('kk');

  render(<ConnectScreen form={EMPTY_FORM} />);
  expect(addressField().value).toBe(HERE);
  expect(keyField().value).toBe('');
});

test.each([
  ['a password typed as part of the address is never saved', 'alex:sec@ret@my-server.com', 'alex@my-server.com'],
  ['nor is one with a slash, in the long form', 'ssh://alex:sec/ret@my-server.com', 'ssh://alex@my-server.com'],
  ['the long form without a password is saved as it is', 'ssh://alex@my-server.com', 'ssh://alex@my-server.com'],
])('%s', async (_name, typed, saved) => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(addressField(), typed);

  cleanup();
  expect(JSON.stringify(fakeVsCode.saved)).not.toMatch(/sec|ret/);
  render(<ConnectScreen form={EMPTY_FORM} />);
  expect(addressField().value).toBe(saved);
});

test('an address left over from another server gives way to the one used last', async () => {
  const user = userEvent.setup();
  render(<ConnectScreen form={EMPTY_FORM} />);
  await user.type(addressField(), 'alex@old-server.com');

  cleanup();
  render(<ConnectScreen form={{ ...EMPTY_FORM, address: 'alex@new-server.com' }} />);

  expect(addressField().value).toBe('alex@new-server.com');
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
