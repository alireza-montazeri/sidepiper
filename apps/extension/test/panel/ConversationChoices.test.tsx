// @vitest-environment jsdom
import './support/fakeVsCode';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { Conversation } from '../../panel/chat/Conversation';
import { untilSame } from './support/onScreen';
import { openSidePiper } from './support/openSidePiper';
import { startScriptedServer, type ScriptedServer } from './support/scriptedServer';

afterEach(cleanup);

/** As this version's server offers them. One from before Task 20 names only the models. */
const OFFER = {
  models: ['sonnet', 'opus', 'haiku'],
  otherModels: ['fable', 'claude-opus-5-5'],
  efforts: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
};

const messageBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Claude' });
const model = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Model' });
const effort = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Effort' });
/** What a picker shows while it is closed. */
const shown = (picker: HTMLSelectElement) => picker.selectedOptions[0]?.textContent;
const isReady = () => screen.queryByRole<HTMLSelectElement>('combobox', { name: 'Model' })?.disabled === false;

async function send(user: UserEvent, text: string): Promise<void> {
  messageBox().focus();
  await user.keyboard(text);
  await until(() => screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled') === 'false');
  await user.keyboard('{Enter}');
}

/** Sends the first message of a new conversation, and says what the server was asked to start. */
async function startWith(user: UserEvent, server: ScriptedServer, text: string): Promise<unknown> {
  await send(user, text);
  const start = await server.next('POST', '/v1/sessions');
  const { model: used, effort: hard } = start.body as { model?: string; effort?: string };
  const conversation = server.conversation([], { ...(used !== undefined && { model: used }), ...(hard !== undefined && { effort: hard }) });
  start.answer(200, { session: conversation.summary });
  const message = await server.next('POST', `/v1/sessions/${conversation.id}/messages`);
  expect(message.body, 'the conversation has the choice already').toEqual({ text });
  conversation.begin(text);
  message.answer(200, { session: conversation.summary });
  await server.answerLoad(conversation);
  conversation.write('Done.');
  conversation.end();
  await untilSame(conversation);
  return start.body;
}

const started = (choice: { readonly model: string; readonly effort?: string }) => ({ project: 'project-one', mode: 'chat', ...choice });

test('the other models that the server offers are below the usual ones, each by a name people know', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer(OFFER);
  const running = await openSidePiper(server);
  render(<Conversation />);
  await until(isReady);

  const others = within(model()).getByRole('group', { name: 'Other models' });
  expect(within(others).getAllByRole('option').map(({ textContent }) => textContent)).toEqual([expect.stringMatching(/^Fable: .*may cost extra/), 'Opus 5.5']);
  expect([...model().options].map(({ value }) => value).slice(0, 5)).toEqual([...OFFER.models, ...OFFER.otherModels]);
  await user.selectOptions(model(), 'Opus 5.5');
  await until(() => shown(model()) === 'Opus 5.5');

  expect(await startWith(user, server, 'Hello')).toEqual(started({ model: 'claude-opus-5-5', effort: 'default' }));
  expect(running.kept.lastModel).toBe('claude-opus-5-5');
  expect(running.asked, 'it is covered as the usual ones are').toEqual([]);
});

test('a model that may cost extra is used only after a yes, and only for that conversation', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer(OFFER);
  const running = await openSidePiper(server, { lastModel: 'haiku' });
  render(<Conversation />);
  await until(isReady);

  running.answer = 'cancel';
  await user.selectOptions(model(), 'fable');
  await until(() => running.asked.length === 1);
  await settle();
  expect(running.asked[0]?.message).toMatch(/Fable.*cost extra/);
  expect(running.asked[0]?.detail).toMatch(/usage credits.*one conversation only/s);
  expect(model().value, 'nothing changes without a yes').toBe('haiku');

  running.answer = 'yes';
  await user.selectOptions(model(), 'fable');
  await until(() => model().value === 'fable');
  expect(await startWith(user, server, 'Hello')).toEqual(started({ model: 'fable', effort: 'default' }));
  expect(model().value, 'the conversation stays with it').toBe('fable');
  expect(running.kept.lastModel).toBe('haiku');

  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await until(() => screen.queryByText(/Ask Claude anything/) !== null);
  expect(model().value).toBe('haiku');
  expect(running.asked).toHaveLength(2);
});

test('any model can be named, and one whose name says that it may cost extra needs a yes too', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer(OFFER);
  const running = await openSidePiper(server);
  render(<Conversation />);
  await until(isReady);

  await user.selectOptions(model(), 'Another model…');
  await until(() => running.helped.includes('askModelName'));
  await settle();
  expect(model().value, 'the user typed no name').toBe('sonnet');

  running.typedModel = 'claude-mythos-5-2';
  running.answer = 'cancel';
  await user.selectOptions(model(), 'Another model…');
  await until(() => running.asked.length === 1);
  await settle();
  expect(model().value).toBe('sonnet');

  running.typedModel = 'claude-opus-4-7';
  await user.selectOptions(model(), 'Another model…');
  await until(() => shown(model()) === 'Opus 4.7');
  expect(await startWith(user, server, 'Hello')).toEqual(started({ model: 'claude-opus-4-7', effort: 'default' }));
  expect(running.asked).toHaveLength(1);
});

test('the effort chosen starts the conversation, counts from the next message when it changes, and starts the next one', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer(OFFER);
  const running = await openSidePiper(server);
  render(<Conversation />);
  await until(isReady);
  expect([...effort().options].map(({ textContent }) => textContent)).toEqual([
    'Default effort',
    ...['Low', 'Medium', 'High', 'Extra high', 'Max'].map((name) => expect.stringMatching(new RegExp(`^${name} effort: \\w`)) as string),
  ]);
  expect(effort().value, 'the first one, when nothing was chosen before').toBe('default');

  await user.selectOptions(effort(), 'high');
  await until(() => effort().value === 'high');
  expect(await startWith(user, server, 'Hello')).toEqual(started({ model: 'sonnet', effort: 'high' }));

  await user.selectOptions(effort(), 'low');
  await until(() => effort().value === 'low');
  await send(user, 'Again');
  expect((await server.next('POST', '/v1/sessions/')).body).toEqual({ text: 'Again', effort: 'low' });
  expect(running.kept.lastEffort).toBe('low');
});

test('the most effort counts for one conversation only, and an unsent choice survives a restart of VS Code', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer(OFFER);
  const cats = server.conversation([{ kind: 'user', text: 'About cats' }], { model: 'haiku', effort: 'medium' });
  const running = await openSidePiper(server, { remembered: cats.id, lastEffort: 'low' });
  render(<Conversation />);
  await server.answerLoad(cats);
  await untilSame(cats);
  expect(effort().value, "the conversation's own").toBe('medium');

  await user.selectOptions(effort(), 'max');
  await until(() => effort().value === 'max');
  expect(running.kept.lastEffort).toBe('low');
  await running.restart();
  await server.answerLoad(cats);
  await untilSame(cats);
  await until(() => effort().value === 'max');

  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  await until(() => screen.queryByText(/Ask Claude anything/) !== null);
  expect(effort().value).toBe('low');
});

test('a server from before efforts and other models is offered and sent neither', async () => {
  const user = userEvent.setup();
  const server = await startScriptedServer({ models: OFFER.models });
  await openSidePiper(server, { lastModel: 'claude-opus-5-5', lastEffort: 'high' });
  render(<Conversation />);
  await until(isReady);

  expect([...model().options].map(({ value }) => value)).toEqual(OFFER.models);
  expect(screen.queryByRole('combobox', { name: 'Effort' })).toBeNull();
  expect(screen.getAllByRole('status').some(({ textContent }) => textContent.includes("Opus 5.5 isn't offered by your server any more"))).toBe(true);
  expect(await startWith(user, server, 'Hello')).toEqual(started({ model: 'sonnet' }));
});
