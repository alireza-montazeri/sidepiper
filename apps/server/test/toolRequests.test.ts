import { randomUUID } from 'node:crypto';
import { MAX_FILE_BYTES } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { memoryInUse } from '../../../test/support/memory';
import { Client } from './support/client';
import { startChat } from './support/startChat';
import { bearer } from './support/send';
import { callDirectly, never, toolAccessOf } from './support/toolServer';
import { startUpload } from './support/upload';

const CODE = { mode: 'code', env: { system: 'linux' } };
const MB = 1024 * 1024;

/** A server on which Claude is working in a Code conversation, and how that Claude reaches its tools. */
async function startWorking() {
  const { client, server, claude } = await startChat({ reply: ['hold', { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Hello');
  await claude.holding();
  return { server, ...(await toolAccessOf(claude, id)) };
}

test.each(['POST', 'GET', 'DELETE'])('%s without the right token gets the same answer everywhere, and none of what it sends is kept in memory', async (method) => {
  const { server, path } = await startWorking();
  const unknown = `/mcp/${randomUUID()}`;
  const size = 20 * MB;
  const before = await memoryInUse();

  const uploads = await Promise.all([path, path, path, unknown, unknown].map((to) => startUpload(`${server.url}${to}`, method, bearer('not-the-token'), size)));
  const kept = (await memoryInUse()) - before;

  expect(kept, `${String(uploads.length)} requests of ${String(size)} bytes have arrived but for their last byte`).toBeLessThan(size);
  expect(uploads.map(({ isAnswered }) => isAnswered()), 'a client that is still sending would never see an answer').not.toContain(true);
  const answers = await Promise.all(uploads.map(({ finish }) => finish()));
  expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([401]));
  expect(new Set(answers.map(({ body }) => body)).size).toBe(1);
});

test('a whole file of 5 MB to write reaches the computer, and again after a reconnect, also if half of it are line breaks', async () => {
  // JSON writes each line break as two characters, so this is as long as such a message gets.
  const content = 'x\n'.repeat(MAX_FILE_BYTES / 2);
  const { client, server, claude } = await startChat({ reply: [{ call: { tool: 'write_file', args: { path: 'data.txt', content } } }, { write: 'Done.' }] });
  const id = await client.start(CODE);
  await client.say(id, 'Write the data.');
  const [call] = await client.calls(1);
  expect((call?.args as { content: string }).content === content).toBe(true);

  const again = await Client.connect(server);
  const [resent = never()] = await again.calls(1);
  expect(resent.callId).toBe(call?.callId);
  expect((resent.args as { content: string }).content === content).toBe(true);
  expect(await again.answerCall(resent, 'Created data.txt.', false, 'created')).toBe(200);
  await client.ended(id);
  expect((await claude.received()).map(({ text }) => text)).toEqual(['Created data.txt.']);
});

test('with the right token, a message of up to 11 MB is answered and a larger one is refused', async () => {
  const { server, path, token } = await startWorking();
  /** A ping of exactly this many bytes. */
  const ping = (size: number) => {
    const message = { jsonrpc: '2.0', id: 1, method: 'ping', params: '' };
    return { ...message, params: ' '.repeat(size - JSON.stringify(message).length) };
  };

  expect(await callDirectly(server, path, token, ping(11 * MB))).toMatchObject({ status: 200, answer: { id: 1, result: {} } });
  expect(await callDirectly(server, path, token, ping(11 * MB + 1))).toEqual({ status: 413, answer: { error: expect.stringMatching(/too much text for one tool call.*5 MB, counted in bytes/is) as string } });
});
