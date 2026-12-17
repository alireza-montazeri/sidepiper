import { describe, expect, test } from 'vitest';
import { connectTo, prepareConnection } from './support/connectTo';

/** Opens nothing, because these tests must not reach out to the addresses they name. */
const serverFor = (typed: string) => prepareConnection({ address: typed }).connection.server;

describe('an address SidePiper can use', () => {
  test.each([
    ['my-server.com', 'https://my-server.com'],
    ['  my-server.com/  ', 'https://my-server.com'],
    ['MY-Server.com:8443', 'https://my-server.com:8443'],
    ['my-server.com/sidepiper/', 'https://my-server.com/sidepiper'],
    ['HTTPS://my-server.com?from=mail#top', 'https://my-server.com'],
    ['8.8.8.8', 'https://8.8.8.8'],
    ['https://raspberrypi:8765', 'https://raspberrypi:8765'],
    ['https://nas.tail1234.ts.net', 'https://nas.tail1234.ts.net'],
  ])('%s is encrypted: %s', (typed, url) => {
    expect(serverFor(typed)).toMatchObject({ url, warnUnencrypted: false });
  });

  test.each([
    ['localhost:8765', 'http://localhost:8765'],
    ['LOCALHOST:8765', 'http://localhost:8765'],
    ['http://localhost:8765', 'http://localhost:8765'],
    ['127.0.0.1:8765', 'http://127.0.0.1:8765'],
    ['[::1]:8765', 'http://[::1]:8765'],
    ['https://localhost:8765', 'https://localhost:8765'],
  ])('%s is this computer, so it needs no warning: %s', (typed, url) => {
    expect(serverFor(typed)).toMatchObject({ url, warnUnencrypted: false });
  });

  test.each([
    ['192.168.1.20:8765', 'http://192.168.1.20:8765'],
    ['http://192.168.1.20:8765/', 'http://192.168.1.20:8765'],
    ['10.0.0.5', 'http://10.0.0.5'],
    ['172.16.0.1', 'http://172.16.0.1'],
    ['172.31.255.254', 'http://172.31.255.254'],
    ['100.64.0.1:8765', 'http://100.64.0.1:8765'],
    ['100.127.255.254:8765', 'http://100.127.255.254:8765'],
    ['[fd7a:115c:a1e0::1]:8765', 'http://[fd7a:115c:a1e0::1]:8765'],
    ['http://[FC00::20]:8765', 'http://[fc00::20]:8765'],
    ['RaspberryPi.local:8765', 'http://raspberrypi.local:8765'],
  ])('%s is a private network without encryption, so it needs a warning: %s', (typed, url) => {
    expect(serverFor(typed)).toMatchObject({ url, warnUnencrypted: true });
  });
});

/** Each of these would send the access key to the wrong place, or send it unencrypted over the internet. */
describe('an address SidePiper refuses, with what to type instead', () => {
  test.each([
    ['http://my-server.com', /isn't encrypted/, /https:\/\/my-server\.com/],
    ['http://8.8.8.8:8765', /isn't encrypted/, /https:\/\/8\.8\.8\.8:8765/],
    ['http://127.0.0.1.example.com', /isn't encrypted/, /https:\/\//],
    ['http://10.0.example.com', /isn't encrypted/, /https:\/\//],
    ['http://192.168.1.20.nip.io', /isn't encrypted/, /https:\/\//],
    ['http://172.32.0.1', /isn't encrypted/, /https:\/\//],
    ['http://100.128.0.1', /isn't encrypted/, /https:\/\//],
    ['http://[2001:db8::1]', /isn't encrypted/, /https:\/\//],
    ['http://my-server.local.example.com', /isn't encrypted/, /https:\/\//],
    ['raspberrypi:8765', /raspberrypi/, /IP address.*https:\/\//],
    ['http://raspberrypi:8765', /raspberrypi/, /IP address.*https:\/\//],
    ['nas.lan', /nas\.lan/, /IP address.*https:\/\//],
    ['nas.tail1234.ts.net:8765', /nas\.tail1234\.ts\.net/, /IP address.*https:\/\//],
    ['https:/my-server.com', /slash/, /https:\/\/ with two slashes/],
    ['http:my-server.com', /slash/, /https:\/\/ with two slashes/],
    ['ssh://my-server.com', /can't use/, /https:\/\//],
    ['localhost@example.com', /user name or password/, /leave/i],
    ['https://owner:secret@my-server.com', /user name or password/, /leave/i],
    ['', /enter the server address/i, /my-server\.com/],
    ['my server', /can't use/, /my-server\.com/],
    ['my-server.com:port', /can't use/, /my-server\.com/],
    ['https://', /can't use/, /my-server\.com/],
  ])('%s', async (typed, summary, nextStep) => {
    const { connection, failure } = connectTo({ address: typed });

    const problem = await failure();

    expect(connection.server).toBeNull();
    expect(problem.summary).toMatch(summary);
    expect(problem.nextStep).toMatch(nextStep);
    expect(problem.field).toBe('address');
  });

  test.each(['127.0.0.1.example.com', '10.0.example.com'])('%s is a public name, so it is encrypted', (typed) => {
    expect(serverFor(typed)).toMatchObject({ url: `https://${typed}`, warnUnencrypted: false });
  });
});
