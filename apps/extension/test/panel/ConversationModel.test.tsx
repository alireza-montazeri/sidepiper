// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

const MODELS = ['sonnet', 'opus', 'haiku'];

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const mainButton = () => screen.getByRole('button', { name: /^(Send|Sending…|Stop|Stopping…)$/ });
const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Model' });
const listButton = () => screen.getByRole('button', { name: 'Conversations' });

async function typeReady(user: UserEvent, keys: string): Promise<void> {
  messageBox().focus();
  await user.keyboard(keys);
  await until(() => mainButton().getAttribute('aria-disabled') === 'false');
}

async function choose(user: UserEvent, title: string): Promise<void> {
  await user.click(listButton());
  await user.click(await screen.findByRole('button', { name: new RegExp(`^${title}`) }));
}

test('the model chosen starts the conversation, and a change during a reply applies from the next message in the same one', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer({ models: MODELS });
  const running = await openSidePiper(server);
  render(<Conversation />);
  await until(() => screen.queryByRole('combobox', { name: 'Model' }) !== null && picker().value !== '');
  expect([...picker().options].map(({ textContent }) => textContent)).toEqual([
    expect.stringMatching(/^Sonnet: \w/),
    expect.stringMatching(/^Opus: \w/),
    expect.stringMatching(/^Haiku: \w/),
  ]);
  expect(picker().value, 'the first one, when nothing was chosen before').toBe('sonnet');

  await user.selectOptions(picker(), 'haiku');
  await typeReady(user, 'Count to three');
  await user.keyboard('{Enter}');
  const start = await server.next('POST', '/v1/sessions');
  expect(start.body).toEqual({ project: 'project-one', mode: 'chat', model: 'haiku' });
  const conversation = server.conversation([], { model: 'haiku' });
  start.answer(200, { session: conversation.summary });
  const first = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  expect(first.body).toEqual({ text: 'Count to three' });
  conversation.begin('Count to three');
  first.answer(200, { session: conversation.summary });
  await server.answerLoad(conversation);
  conversation.write('One, ');
  await untilSame(conversation);

  await user.selectOptions(picker(), 'opus');
  conversation.write('two, three.');
  conversation.end();
  await untilSame(conversation);
  expect(server.asked, 'the reply being written goes on as it was').toHaveLength(3);
  expect(picker().value).toBe('opus');

  await typeReady(user, 'Again');
  await user.keyboard('{Enter}');
  const second = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  expect(second.body).toEqual({ text: 'Again', model: 'opus' });
  expect(running.kept.lastModel).toBe('opus');
});

test('each conversation shows its own model, and a new one starts with the last choice', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer({ models: MODELS });
  const cats = server.conversation([{ kind: 'user', text: 'About cats' }], { model: 'haiku' });
  const dogs = server.conversation([{ kind: 'user', text: 'About dogs' }], { model: 'opus', updated: 2 });
  await openSidePiper(server, { remembered: cats.id, lastModel: 'sonnet' });
  render(<Conversation />);
  await server.answerLoad(cats);
  await untilSame(cats);
  expect(picker().value).toBe('haiku');

  await choose(user, 'About dogs');
  await server.answerLoad(dogs);
  await untilSame(dogs);
  expect(picker().value).toBe('opus');
  await user.selectOptions(picker(), 'sonnet');

  await choose(user, 'About cats');
  await server.answerLoad(cats);
  await untilSame(cats);
  expect(picker().value).toBe('haiku');
  await choose(user, 'About dogs');
  await server.answerLoad(dogs);
  await untilSame(dogs);
  expect(picker().value, 'what was chosen for it, until it is sent').toBe('sonnet');

  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await until(() => screen.queryByText(/Ask Claude anything/) !== null);
  expect(picker().value).toBe('sonnet');
});

test('a last choice that the server no longer offers gives way to its first model, and the user is told', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer({ models: ['sonnet', 'haiku'] });
  await openSidePiper(server, { lastModel: 'opus' });
  render(<Conversation />);
  await until(() => screen.queryByRole('combobox', { name: 'Model' }) !== null && picker().value !== '');

  expect(picker().value).toBe('sonnet');
  const note = screen.getAllByRole('status').find(({ textContent }) => textContent.includes('Opus'));
  expect(note?.textContent).toMatch(/Opus isn't offered by your server any more\. New conversations use Sonnet/);
  await typeReady(user, 'Hello');
  await user.keyboard('{Enter}');
  expect((await server.next('POST', '/v1/sessions')).body).toEqual({ project: 'project-one', mode: 'chat', model: 'sonnet' });
});

test('a model this version of SidePiper does not know is offered by its plain name', async () => {
  const server = await startScriptedServer({ models: ['sonnet', 'claude-future-9'] });
  await openSidePiper(server);
  render(<Conversation />);
  await until(() => screen.queryByRole('combobox', { name: 'Model' }) !== null && picker().options.length === 2);

  expect(picker().options[1]?.textContent).toBe('claude-future-9');
});
