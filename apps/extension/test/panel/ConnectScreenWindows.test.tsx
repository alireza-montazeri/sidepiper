// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { ConnectScreen } from '../../panel/connect/ConnectScreen';
import { usePanel } from '../../panel/host';
import { openSidePiper, SharedServer, type RunningSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const KEY_ONE = 'a'.repeat(43);
const KEY_TWO = 'b'.repeat(43);

/** The Connect form, with what the extension of this window says. */
function Form() {
  const { state } = usePanel();
  return state?.connectForm ? <ConnectScreen form={state.connectForm} /> : null;
}

async function enter(user: UserEvent, address: string, key: string): Promise<void> {
  const addressField = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Server address' });
  await user.clear(addressField);
  await user.type(addressField, address);
  await user.click(screen.getByLabelText('Access key'));
  await user.keyboard(`${key}{Enter}`);
}

/** Waits until this window has begun anew after the state it showed at `from`, and is connected. */
async function connectedAgain(window: RunningSidePiper, from: number): Promise<void> {
  await until(() => {
    const after = window.shown.slice(from);
    return after.some(({ connection }) => connection.status === 'connecting') && after.at(-1)?.connection.status === 'connected';
  });
}

const formIsGone = () => screen.queryByRole('textbox', { name: 'Server address' }) === null;

// Finding 10 of the security pass, decision 8. The part that calls VS Code's own store stays a check by hand.
test('two windows that share one saved server keep each key with its address, whichever window connects', async () => {
  const user = userEvent.setup();
  const one = await startScriptedServer({ key: KEY_ONE });
  const two = await startScriptedServer({ key: KEY_TWO });
  const shared = new SharedServer();
  const first = await openSidePiper(one, { shared });
  const second = await openSidePiper(one, { shared, isDrawn: false });
  render(<Form />);

  let from = second.shown.length;
  await enter(user, one.url, KEY_ONE);
  await until(formIsGone);
  await connectedAgain(second, from);

  first.sidePiper.receive({ type: 'changeServer' });
  from = second.shown.length;
  await enter(user, two.url, KEY_TWO);
  await until(formIsGone);
  await connectedAgain(second, from);
  expect([...one.keysHeard], 'the first server never got the second key').toEqual([KEY_ONE]);
  expect([...two.keysHeard]).toEqual([KEY_TWO]);
  await until(() => two.streams === 2 && one.streams === 0);

  // The other window's panel sends the same as this one's form does.
  second.sidePiper.receive({ type: 'changeServer' });
  second.sidePiper.receive({ type: 'connect', address: one.url, key: KEY_ONE });
  await until(() => one.streams === 2 && two.streams === 0);

  expect([...one.keysHeard]).toEqual([KEY_ONE]);
  expect([...two.keysHeard], 'the second server never got the first key').toEqual([KEY_TWO]);
  expect(shared.saved?.key).toBe(KEY_ONE);
  expect(shared.saved?.address).toContain(new URL(one.url).host);
  expect(second.shown.at(-1)?.connection).toMatchObject({ status: 'connected' });
  expect(formIsGone(), 'this window followed, so its form is gone').toBe(true);
}, 30_000);
