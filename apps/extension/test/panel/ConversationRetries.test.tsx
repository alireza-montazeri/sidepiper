// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { controlClock, until } from '../../../../test/support/clock';
import { openRemembered, reconnect, untilSame } from './support/onScreen';

afterEach(cleanup);

/** The line at the end of the conversation while Claude works. */
const working = () => within(screen.getByRole('region', { name: 'Conversation' })).queryByText(/^Claude is working…$|tries again/)?.textContent;

/** What screen readers have been given to say about the state of the reply. */
const statusSaid = () => screen.queryByRole('status', { name: 'Reply' })?.textContent ?? '';

test('while Claude tries again to reach Anthropic, the conversation says which try it is, and the line goes when text comes', async () => {
  const { conversation } = await openRemembered([]);
  conversation.begin('Count to three');
  await until(() => working() === 'Claude is working…');

  conversation.retrying(1);
  await until(() => working() !== 'Claude is working…');
  expect(working()).toBe("Claude can't reach Anthropic right now, so it tries again: 1 of 10.");
  const said = statusSaid();
  conversation.retrying(2);
  await until(() => working()?.includes('2 of 10') === true);
  expect(statusSaid(), 'said once, not for every try').toBe(said);
  expect(said).toBe("Claude can't reach Anthropic right now, so it tries again.");

  conversation.write('One, two, three.');
  await until(() => working() === undefined);
  conversation.end();
  await untilSame(conversation);
  expect(statusSaid()).toBe('');
});

test('after a reconnect in the middle, the line says the try the server is at, and a failure ends it', async () => {
  controlClock();
  const { server, conversation } = await openRemembered([]);
  conversation.begin('Count to three');
  conversation.retrying(2);
  await until(() => working()?.includes('2 of 10') === true);

  conversation.miss(() => {
    conversation.retrying(3);
  });
  await reconnect(server);
  await server.answerLoad(conversation);
  await until(() => working()?.includes('3 of 10') === true);

  conversation.end('failed', { kind: 'error', text: 'Anthropic is busy. Wait a few minutes, then send your message again.', actor: 'nobody', cause: 'busy' });
  await until(() => screen.queryByRole('article', { name: 'Problem' }) !== null);
  expect(working()).toBeUndefined();
  expect(statusSaid()).toBe('');
});
