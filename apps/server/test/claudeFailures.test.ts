import type { ErrorItem } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { startChat } from './support/startChat';

/** The error that ended the last request, as the events told it and as the conversation keeps it. */
async function failWith(...[scenario]: Parameters<typeof startChat>) {
  const { client } = await startChat(scenario);
  const id = await client.start();
  await client.say(id, 'Hi');
  await client.ended(id);
  const told = client.heard(id).flatMap((event) => (event.type === 'item' && event.item.kind === 'error' ? [event.item] : []));
  const { history } = await client.load(id);
  expect(told).toEqual([history.at(-1)]);
  return history.at(-1) as ErrorItem;
}

test('Claude Code that is not signed in asks whoever set up the server to sign it in, with its own words only as a detail', async () => {
  const entry = await failWith({ reply: [{ fail: 'notSignedIn' }] });

  expect(entry).toEqual({
    kind: 'error',
    text: expect.stringMatching(/isn't signed in.*ask whoever set up the server to sign .* in again/is) as string,
    actor: 'owner',
    cause: 'signedOut',
    said: 'Not logged in · Please run /login',
  });
  expect(entry.text).not.toMatch(/\/login/);
});

test("a conversation's summary says how its last request failed, until one ends otherwise", async () => {
  const { client, imitate } = await startChat({ reply: [{ fail: 'busy' }] });
  const id = await client.start();
  await client.say(id, 'Hi');
  await client.ended(id);
  const { session, history } = await client.load(id);
  expect(session).toMatchObject({ lastRequest: 'failed', problem: (history.at(-1) as ErrorItem).text });
  const told = client.heard(id).flatMap((event) => (event.type === 'session' ? [event.session] : []));
  expect(told.at(-1)).toEqual(session);

  await imitate({});
  await client.say(id, 'Again');
  await client.ended(id, 2);
  expect((await client.load(id)).session).not.toHaveProperty('problem');
});

test("a plan's usage limit says when it resets, as a moment, and nobody has to act; a restart keeps all of it", async () => {
  const resetsAt = Date.UTC(2026, 11, 23, 15, 0, 0) / 1000;
  const chat = await startChat({ reply: [{ fail: 'usageLimit', resetsAt }] });
  const id = await chat.client.start();
  await chat.client.say(id, 'Hi');
  await chat.client.ended(id);
  const entry = (await chat.client.load(id)).history.at(-1);

  expect(entry).toEqual({
    kind: 'error',
    text: expect.stringMatching(/usage limit.*has been reached.*send your message again once it resets/is) as string,
    actor: 'nobody',
    cause: 'usageLimit',
    said: expect.stringMatching(/session limit/) as string,
    resetsAt: resetsAt * 1000,
  });
  const { client } = await chat.restart();
  expect((await client.load(id)).history.at(-1)).toEqual(entry);
});

test.each([
  ['an ended sign-in', 'subscription', { fail: 'signInEnded' }, 'owner', 'signedOut', /isn't signed in, or its sign-in has ended.*whoever set up the server/is],
  ['a refused API key', 'apiKey', { fail: 'keyRefused' }, 'owner', 'keyRefused', /refused the API key.*whoever set up the server to check the key/is],
  ['a refused key from a helper', 'apiKeyHelper', { fail: 'keyRefused' }, 'owner', 'keyRefused', /refused the API key/i],
  ['no credit', 'apiKey', { fail: 'noCredit' }, 'owner', 'noCredit', /no credit left.*whoever set up the server to add credit/is],
  ['too many requests with an API key', 'apiKey', { fail: 'rateLimit' }, 'nobody', 'rateLimit', /too many requests.*wait a few minutes/is],
  ['a service that stays busy', 'subscription', { fail: 'busy' }, 'nobody', 'busy', /busy.*wait a few minutes, then send your message again/is],
  ['a conversation too long', 'subscription', { fail: 'tooLong' }, 'user', 'tooLong', /too long.*start a new conversation/is],
  ['replies cut at their length limit', 'subscription', { fail: 'cutOff' }, 'user', 'cutOff', /cut off.*ask for a shorter answer/is],
  ['a mark SidePiper does not know', 'subscription', { error: 'Something new: 418', mark: 'brand_new' }, 'user', 'other', /send your message again/i],
  ['the old mark for anything else', 'subscription', { error: 'API Error: 402 Pay up' }, 'user', 'other', /send your message again/i],
] as const)('%s has its own words, who acts and what to do next, with Claude Code\'s words apart', async (_case, signIn, step, actor, cause, words) => {
  const entry = await failWith({ signIn, reply: [{ write: 'One ' }, step] });

  expect(entry).toEqual({ kind: 'error', text: expect.stringMatching(words) as string, actor, cause, said: expect.any(String) as string });
  expect(entry.said).not.toBe('');
  expect(entry.text, "Claude Code's words aren't in SidePiper's").not.toContain(entry.said?.slice(0, 20));
});

/** Invented: a newer Claude Code may send a mark as null, or as another kind of value. */
test.each([
  ['a mark', { reply: [{ write: 'One ' }, { error: 'Something new', mark: null }] }],
  ['a reason the request ended', { reply: [{ write: 'One ' }, { error: 'Something new', mark: 'brand_new', reason: null }] }],
  ['the source of the key', { keySourceIsNull: true, reply: [{ write: 'One ' }, { error: 'Something new', mark: 'brand_new' }] }],
] as const)('%s of an unexpected kind still leaves the reply with the general message', async (_case, scenario) => {
  const entry = await failWith(scenario);

  expect(entry).toEqual({ kind: 'error', text: expect.stringMatching(/for a reason SidePiper doesn't know.*send your message again/is) as string, actor: 'user', cause: 'other', said: 'Something new' });
});

test('a known mark without any words still gets its own message', async () => {
  const entry = await failWith({ reply: [{ error: '', mark: 'billing_error' }] });

  expect(entry).toEqual({ kind: 'error', text: expect.stringMatching(/no credit left.*whoever set up the server to add credit/is) as string, actor: 'owner', cause: 'noCredit' });
});

test('a mark SidePiper does not know, without any words, says Claude didn\'t say why', async () => {
  const entry = await failWith({ reply: [{ error: '', mark: 'brand_new' }] });

  expect(entry).toMatchObject({ cause: 'gaveUp', actor: 'user' });
});
