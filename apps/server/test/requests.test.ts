import { request } from 'node:http';
import { ErrorAnswerSchema, MAX_REQUEST_BYTES } from '@sidepiper/protocol';
import { describe, expect, test } from 'vitest';
import { captureOutput } from './support/captureOutput';
import { bearer, send } from './support/send';
import { startTestServer } from './support/testServer';

test.each(['//', '//v1/health', '/\\', '/\\v1/health', '*'])('the address %s is refused as a bad request, not as a server fault', async (path) => {
  const printed = captureOutput();
  const server = await startTestServer();

  const answer = await send(server.url, path, { headers: bearer(server.key) });

  expect(answer.status).toBe(400);
  expect(ErrorAnswerSchema.parse(JSON.parse(answer.body)).error).toContain('address');
  expect(printed()).toBe('');
});

test.each([
  ['missing', ''],
  ['empty', '?project='],
  ['too short', '?project=seven77'],
  ['too long', `?project=${'p'.repeat(81)}`],
  ['a path', '?project=../../another'],
])('an event stream for a project that is %s is refused with what to fix', async (_description, query) => {
  const server = await startTestServer();

  const answer = await send(server.url, `/v1/events${query}`, { headers: bearer(server.key) });

  expect(answer.status).toBe(400);
  expect(ErrorAnswerSchema.parse(JSON.parse(answer.body)).error).toMatch(/project.*8 to 80/is);
});

describe.each([
  ['declared', (size: number) => ({ 'Content-Length': size })],
  ['not declared', () => ({ 'Transfer-Encoding': 'chunked' })],
])('a request over the size limit, with its size %s', (_description, sizeHeader) => {
  const body = Buffer.alloc(MAX_REQUEST_BYTES + 1);

  test.each([
    ['413 with the key', 413, /too large.*25 MB/is],
    ['401 without it', 401, /access key/],
  ])('really receives the %s, and the server keeps working', async (_answer, status, message) => {
    const server = await startTestServer();
    const key = status === 401 ? 'wrong' : server.key;

    const answer = await send(server.url, '/v1/health', { method: 'POST', headers: { ...bearer(key), ...sizeHeader(body.length) }, body });

    expect(answer.status).toBe(status);
    expect(ErrorAnswerSchema.parse(JSON.parse(answer.body)).error).toMatch(message);
    expect((await send(server.url, '/v1/health', { headers: bearer(server.key) })).status).toBe(200);
  });
});

test('someone without the key who never stops sending is cut off, and the server keeps working', async () => {
  const printed = captureOutput();
  const server = await startTestServer();

  const outcome = await sendUntilCutOff(server.url, 8 * MAX_REQUEST_BYTES);

  expect(outcome).toBe('cut off');
  expect(printed()).toBe('');
  expect((await send(server.url, '/v1/health', { headers: bearer(server.key) })).status).toBe(200);
});

/** Sends one long request in pieces, and stops by itself if the server never ends it. */
async function sendUntilCutOff(url: string, giveUpAfter: number): Promise<'cut off' | 'still accepted'> {
  const outgoing = request(`${url}/v1/health`, { method: 'POST', agent: false });
  const cutOff = new Promise<'cut off'>((resolve) => {
    outgoing.on('error', () => {
      resolve('cut off');
    });
  });
  const piece = Buffer.alloc(1024 * 1024);
  for (let sent = 0; sent < giveUpAfter; sent += piece.length) {
    if (outgoing.write(piece)) continue;
    const ready = new Promise<'ready'>((resolve) => {
      outgoing.once('drain', () => {
        resolve('ready');
      });
    });
    if ((await Promise.race([ready, cutOff])) === 'cut off') return 'cut off';
  }
  outgoing.destroy();
  return 'still accepted';
}

/** Each would be read as another address than the one sent, some of them as Claude's tools, which the key doesn't open. */
test.each(['/v1/..\\mcp/x', '/v1/../mcp/x', '/v1/%2e%2e/mcp/x', '/v1/%2E%2E/health', '/v1/./health', '/v1/health/..', '/v1\\health', '/v1/health#part', '/v1/events?project="project-one"'])(
  'the address %s, which changes when it is read, is refused with or without the key',
  async (path) => {
    const printed = captureOutput();
    const server = await startTestServer();

    for (const headers of [bearer(server.key), {}]) {
      const answer = await send(server.url, path, { headers });
      expect(answer.status).toBe(400);
      expect(ErrorAnswerSchema.parse(JSON.parse(answer.body)).error).toMatch(/address isn't valid/);
    }
    expect(printed()).toBe('');
  },
);
