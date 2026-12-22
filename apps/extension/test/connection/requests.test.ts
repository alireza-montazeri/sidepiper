import { MAX_SESSION_BYTES } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import * as z from 'zod';
import type { Request } from '../../src/connection/connection';
import { prepareConnection } from './support/connectTo';
import { always, startOddServer } from './support/oddServer';

const SEND: Request<unknown> = { method: 'POST', path: '/v1/sessions/x/messages?project=project-one', body: { text: 'Hi' }, answer: z.unknown() };

async function problemOf(request: Promise<unknown>) {
  const error: unknown = await request.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  return (error as { problem?: unknown }).problem;
}

test.each([400, 404, 409, 413, 429])("a refusal (%i) reaches the user in the server's own words", async (status) => {
  const server = await startOddServer(
    always(status, JSON.stringify({ error: 'Claude is still working on your last message. Wait for the reply, or stop it, then send this message again.' })),
  );
  const { connection } = prepareConnection({ address: server.url });

  expect(await problemOf(connection.request(SEND))).toEqual({
    summary: 'Claude is still working on your last message.',
    nextStep: 'Wait for the reply, or stop it, then send this message again.',
    field: null,
    actor: 'user',
    kind: 'refused',
  });
});

test.each([
  ['a web page', '<!DOCTYPE html><title>Too many requests</title>'],
  ['JSON of another kind', '{"message":"Slow down, please"}'],
])("a refusal that isn't SidePiper's (%s) is never shown as it is", async (_description, body) => {
  const server = await startOddServer(always(429, body));
  const { connection } = prepareConnection({ address: server.url });

  const problem = await problemOf(connection.request(SEND));

  expect(problem).toMatchObject({ summary: expect.stringMatching(/isn't SidePiper/) as unknown });
  expect(JSON.stringify(problem)).not.toMatch(/Too many|Slow down/);
});

test('a history may be far longer than other answers, but not without end', async () => {
  const long = JSON.stringify({ text: 'x'.repeat(3 * 1024 * 1024) });
  const server = await startOddServer(always(200, long));
  const { connection } = prepareConnection({ address: server.url });
  const load = { method: 'GET', path: '/v1/sessions/x?project=project-one', answer: z.object({ text: z.string() }) } as const;

  await expect(connection.request({ ...load, maxLength: 2 * MAX_SESSION_BYTES })).resolves.toEqual(JSON.parse(long));
  expect(await problemOf(connection.request(load))).toMatchObject({ summary: expect.stringMatching(/ran into a problem/) as unknown });
});
