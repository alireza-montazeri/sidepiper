import { ErrorAnswerSchema } from '@sidepiper/protocol';
import { expect, test } from 'vitest';
import { memoryInUse } from '../../../test/support/memory';
import { bearer } from './support/send';
import { startChat } from './support/startChat';
import { callDirectly, toolAccessOf } from './support/toolServer';
import { startUpload } from './support/upload';

const MB = 1024 * 1024;
const TOO_MUCH = 'The SidePiper server is receiving too much at once right now. Wait a minute, then send this again.';

/** A ping of exactly this many bytes, as Claude Code sends one to its tool server. */
function ping(size: number) {
  const message = { jsonrpc: '2.0', id: 1, method: 'ping', params: '' };
  return { ...message, params: ' '.repeat(size - JSON.stringify(message).length) };
}

test(
  "thirty messages of 24 MB at once keep the server's memory within 150 MB, those past the limit are refused in words, and honest requests still go",
  async () => {
    const { client, server, claude } = await startChat({ reply: ['hold', { write: 'Done.' }] });
    const working = await client.start({ mode: 'code', env: { system: 'linux' } });
    await client.say(working, 'Hello');
    await claude.holding();
    const { path, token } = await toolAccessOf(claude, working);
    const target = await client.start();
    const size = 24 * MB;
    const before = await memoryInUse();

    // Half of them don't say how large they are, so they can only be counted as they arrive.
    const uploads = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        startUpload(`${server.url}/v1/sessions/${target}/messages?project=project-one`, 'POST', bearer(server.key), size, index % 2 === 0),
      ),
    );
    const kept = (await memoryInUse()) - before;

    expect(kept, `30 messages of ${String(size)} bytes have arrived but for their last byte`).toBeLessThan(150 * MB);
    const honest = await client.start();
    await client.say(honest, 'A short question');
    expect(await callDirectly(server, path, token, ping(1000))).toMatchObject({ status: 200, answer: { result: {} } });
    await client.stop(working);

    const answers = await Promise.all(uploads.map(({ finish }) => finish()));
    const refused = answers.filter(({ status }) => status === 429);
    expect(refused.length).toBeGreaterThanOrEqual(26);
    expect(new Set(refused.map(({ body }) => ErrorAnswerSchema.parse(JSON.parse(body)).error))).toEqual(
      new Set([TOO_MUCH]),
    );
  },
  60_000,
);

test(
  'calls of Claude count toward the same limit: of nine calls of 11 MB at once, the one past it is refused in words, and a small call still goes',
  async () => {
    const { client, server, claude } = await startChat({ reply: ['hold', { write: 'Done.' }] });
    const working = await client.start({ mode: 'code', env: { system: 'linux' } });
    await client.say(working, 'Hello');
    await claude.holding();
    const { path, token } = await toolAccessOf(claude, working);

    const uploads = await Promise.all(Array.from({ length: 9 }, () => startUpload(`${server.url}${path}`, 'POST', bearer(token), 11 * MB)));

    expect(await callDirectly(server, path, token, ping(1000))).toMatchObject({ status: 200, answer: { result: {} } });
    const answers = await Promise.all(uploads.map(({ finish }) => finish()));
    expect(answers.filter(({ status }) => status === 429)).toEqual([{ status: 429, body: JSON.stringify({ error: TOO_MUCH }) }]);
  },
  60_000,
);
