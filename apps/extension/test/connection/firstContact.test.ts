import dns from 'node:dns';
import { once } from 'node:events';
import { createServer } from 'node:net';
import tls from 'node:tls';
import { expect, onTestFinished, test, vi } from 'vitest';
import { controlClock, until } from '../../../../test/support/clock';
import { startTestServer } from '../../../server/test/support/testServer';
import manifest from '../../package.json';
import { SELF_SIGNED } from './support/certificate';
import { connectTo, SOME_KEY } from './support/connectTo';
import { always, HEALTHY, listenOnFreePort, sayHello, startOddServer, withEvents } from './support/oddServer';

test('the right address and key connect to a SidePiper server', async () => {
  const server = await startTestServer();

  const { reached } = connectTo({ address: server.url, key: ` ${server.key} ` });

  expect(await reached('connected')).toEqual({ status: 'connected' });
});

test('every request says it comes from SidePiper, and nothing about the user', async () => {
  const server = await startOddServer(withEvents(sayHello));

  await connectTo({ address: server.url }).reached('connected');

  expect(server.requests.map(({ path }) => path)).toEqual(['/v1/health', '/v1/events?project=project-one']);
  for (const { headers } of server.requests) {
    expect(headers).toEqual({
      host: new URL(server.url).host,
      authorization: `Bearer ${SOME_KEY}`,
      'user-agent': `SidePiper/${manifest.version}`,
      connection: 'close',
    });
  }
});

test('a key the server refuses is asked for again', async () => {
  const server = await startTestServer();

  const problem = await connectTo({ address: server.url, key: SOME_KEY }).failure();

  expect(problem.summary).toMatch(/didn't accept this access key/);
  expect(problem.nextStep).toMatch(/enter it again/);
  expect(problem.field).toBe('key');
});

test.each([
  ['empty', '', /enter the access key/i],
  ['only spaces', '   ', /enter the access key/i],
  ['cut short', 'k'.repeat(42), /copy the whole key/i],
  ['on two lines', `${'k'.repeat(21)}\r\n${'k'.repeat(22)}`, /copy the whole key/i],
  ['an emoji', `${'k'.repeat(42)}🔑`, /copy the whole key/i],
])('a key that can\'t be right (%s) is caught before anything is sent', async (_description, key, message) => {
  const server = await startOddServer(always(200, JSON.stringify(HEALTHY)));

  const problem = await connectTo({ address: server.url, key }).failure();

  expect(`${problem.summary} ${problem.nextStep}`).toMatch(message);
  expect(problem.field).toBe('key');
  expect(server.requests).toEqual([]);
});

/** Stands in for the network's answer about a name, which must not depend on where the tests run. */
function answerLookups(code: string): void {
  type Callback = (error: NodeJS.ErrnoException) => void;
  const lookup = vi.spyOn(dns, 'lookup').mockImplementation(((_name: string, _options: unknown, done: Callback) => {
    done(Object.assign(new Error(code), { code }));
  }) as unknown as typeof dns.lookup);
  onTestFinished(() => {
    lookup.mockRestore();
  });
}

test('a name that does not exist points at the spelling', async () => {
  answerLookups('ENOTFOUND');

  const problem = await connectTo({ address: 'my-sevrer.com' }).failure();

  expect(problem.summary).toBe("SidePiper couldn't find my-sevrer.com.");
  expect(problem.nextStep).toMatch(/spelling/);
  expect(problem.field).toBe('address');
});

test('nothing listening says to start the server', async () => {
  const stopped = createServer();
  const address = await listenOnFreePort(stopped);
  stopped.close();
  await once(stopped, 'close');

  const problem = await connectTo({ address }).failure();

  expect(problem.summary).toBe(`SidePiper isn't running at ${address}.`);
  expect(problem.nextStep).toMatch(/started/);
});

test('nothing listening on a private address without a port says to add the port', async () => {
  // Pretended, because something may really use port 80 on the computer that runs the tests.
  answerLookups('ECONNREFUSED');

  const problem = await connectTo({ address: 'raspberrypi.local' }).failure();

  expect(problem.summary).toBe("SidePiper isn't running at raspberrypi.local.");
  expect(problem.nextStep).toMatch(/raspberrypi\.local:8765/);
  expect(problem.field).toBe('address');
});

test.each([
  ['says nothing', () => undefined],
  ['stops halfway through its answer', (_request: unknown, response: { write(text: string): void }) => {
    response.write('{"name":');
  }],
])('a server that %s is given up after 15 seconds', async (_description, answer) => {
  controlClock();
  const server = await startOddServer(answer);
  const { states, failure } = connectTo({ address: server.url });
  await until(() => server.requests.length === 1);

  await vi.advanceTimersByTimeAsync(14_999);
  expect(states).toEqual([{ status: 'connecting' }]);
  await vi.advanceTimersByTimeAsync(1);

  expect((await failure()).summary).toBe(`${new URL(server.url).host} didn't answer.`);
});

test('a certificate nobody trusts stops the connection before the key is sent', async () => {
  const server = await startOddServer(always(200, JSON.stringify(HEALTHY)), { encrypted: true });

  const problem = await connectTo({ address: server.url }).failure();

  expect(problem.summary).toMatch(/certificate/);
  expect(problem.nextStep).toMatch(/whoever set up the server/);
  expect(server.requests).toEqual([]);
});

test('a certificate this computer trusts connects', async () => {
  const trusted = tls.getCACertificates('default');
  tls.setDefaultCACertificates([...trusted, SELF_SIGNED.cert]);
  onTestFinished(() => {
    tls.setDefaultCACertificates(trusted);
  });
  const server = await startOddServer(withEvents(sayHello), { encrypted: true });

  await connectTo({ address: server.url }).reached('connected');
});

test('https:// to a server without encryption says what to change', async () => {
  const server = await startOddServer(always(200, JSON.stringify(HEALTHY)));

  const problem = await connectTo({ address: server.url.replace('http:', 'https:') }).failure();

  expect(problem.summary).toMatch(/doesn't offer an encrypted connection/);
  expect(problem.nextStep).toMatch(/without https:\/\//);
  expect(server.requests).toEqual([]);
});

test.each([
  ['a proxy without SidePiper behind it', 502, ''],
  ['a proxy that expects SidePiper back soon', 503, ''],
  ['a proxy that gave up waiting', 504, '<h1>Gateway time-out</h1>'],
  ['a Cloudflare Tunnel that is down', 530, 'error code: 1033'],
])('%s (%i) says the server is off', async (_description, status, body) => {
  const server = await startOddServer(always(status, body));

  const problem = await connectTo({ address: server.url }).failure();

  expect(problem.summary).toMatch(/server.*is off or can't be reached/);
  expect(problem.nextStep).toMatch(/started/);
  expect(problem.field).toBeNull();
});

test.each([
  ['a web page', always(200, '<!DOCTYPE html><title>Welcome</title>')],
  ['null', always(200, 'null')],
  ['other JSON', always(200, '{"status":"ok"}')],
  ['a page that is not there', always(404, 'Not found')],
  ['a sign-in page of its own', always(401, '<title>Router</title>', { 'WWW-Authenticate': 'Basic' })],
  ['a block by a firewall', always(403, '<title>Just a moment...</title>')],
  ['an error from another program', always(500, '<title>Error</title>')],
])('something else that answers (%s) is not taken for SidePiper', async (_description, answer) => {
  const server = await startOddServer(answer);

  const problem = await connectTo({ address: server.url }).failure();

  expect(problem.summary).toMatch(/isn't SidePiper/);
  expect(problem.nextStep).toMatch(/check the address/i);
  expect(problem.field).toBe('address');
});

test('an answer that never ends is cut off', async () => {
  const server = await startOddServer((_request, response) => {
    const send = () => {
      while (!response.destroyed && response.write('x'.repeat(64 * 1024)));
    };
    response.on('drain', send);
    send();
  });

  expect((await connectTo({ address: server.url }).failure()).summary).toMatch(/isn't SidePiper/);
});

test('something that does not speak HTTP is not taken for SidePiper', async () => {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.end('SSH-2.0-OpenSSH_10.0\r\n');
  });
  onTestFinished(() => {
    server.close();
  });

  const problem = await connectTo({ address: await listenOnFreePort(server) }).failure();

  expect(problem.summary).toMatch(/isn't SidePiper/);
});

test('a redirect is not followed, so the key never reaches another server', async () => {
  const other = await startOddServer(always(200, JSON.stringify(HEALTHY)));
  const server = await startOddServer(always(302, '', { Location: `${other.url}/v1/health` }));

  const problem = await connectTo({ address: server.url }).failure();

  expect(problem.summary).toMatch(/isn't SidePiper/);
  expect(other.requests).toEqual([]);
});

test.each([
  ['an older server', { ...HEALTHY, protocol: HEALTHY.protocol - 1 }, /update the server/i],
  ['a newer server', { ...HEALTHY, protocol: HEALTHY.protocol + 1 }, /update the sidepiper extension/i],
  // A new version is exactly when the rest of the answer may look different.
  ['a newer server with another kind of answer', { name: 'sidepiper', protocol: HEALTHY.protocol + 1, engines: [] }, /update the sidepiper extension/i],
])('%s says which side to update', async (_description, health, nextStep) => {
  const server = await startOddServer(always(200, JSON.stringify(health)));

  const problem = await connectTo({ address: server.url }).failure();

  expect(problem.summary).toMatch(/different versions/);
  expect(problem.nextStep).toMatch(nextStep);
  expect(problem.field).toBeNull();
});

test.each([
  ['a fault it reports', always(500, '{"error":"Something went wrong on the SidePiper server."}')],
  ['an answer with a part missing', always(200, JSON.stringify({ ...HEALTHY, claude: undefined }))],
])('a SidePiper server that has trouble (%s) is not called something else', async (_description, answer) => {
  const server = await startOddServer(answer);

  const problem = await connectTo({ address: server.url }).failure();

  expect(problem.summary).toMatch(/SidePiper server.*ran into a problem/);
  expect(problem.nextStep).toMatch(/restart the server/);
});
