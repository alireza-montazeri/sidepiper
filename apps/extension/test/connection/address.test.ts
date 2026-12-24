import { describe, expect, test } from 'vitest';
import { connectTo, prepareConnection } from './support/connectTo';

/** Opens nothing, because these tests must not reach out to the addresses they name. */
const serverFor = (typed: string) => prepareConnection({ address: typed }).connection.server;

describe('an address of another computer is reached with SSH', () => {
  test.each([
    ['alex@203.0.113.10', 'alex@203.0.113.10', 'alex@203.0.113.10', null],
    ['  alex@my-server.com/ ', 'alex@my-server.com', 'alex@my-server.com', null],
    ['ssh alex@my-server.com', 'alex@my-server.com', 'alex@my-server.com', null],
    ['ssh://alex@my-server.com:2222', 'alex@my-server.com:2222', 'alex@my-server.com', '2222'],
    ['alex@[2001:db8::1]:2222', 'alex@[2001:db8::1]:2222', 'alex@2001:db8::1', '2222'],
    // A name from the user's own SSH settings.
    ['home-server', 'home-server', 'home-server', null],
    // Another system on this computer, such as WSL, has a sign-in of its own.
    ['alex@localhost:2222', 'alex@localhost:2222', 'alex@localhost', '2222'],
    ['127.0.0.1.example.com', '127.0.0.1.example.com', '127.0.0.1.example.com', null],
  ])('%s', (typed, address, destination, port) => {
    expect(serverFor(typed)).toEqual({ address, name: address, ssh: { destination, port } });
  });
});

describe('a server on this computer is reached directly', () => {
  test.each([
    ['127.0.0.1:8765', 'http://127.0.0.1:8765', '127.0.0.1:8765'],
    // As versions before SSH saved it.
    ['http://127.0.0.1:8765', 'http://127.0.0.1:8765', '127.0.0.1:8765'],
    ['LOCALHOST:9000/', 'http://localhost:9000', 'localhost:9000'],
    ['localhost', 'http://localhost:8765', 'localhost:8765'],
    ['[::1]:8765', 'http://[::1]:8765', '[::1]:8765'],
  ])('%s', (typed, address, name) => {
    expect(serverFor(typed)).toEqual({ address, name, ssh: null });
  });
});

/** Nothing that isn't plainly a name or address may become part of a command line. */
describe('an address SidePiper refuses, with what to type instead', () => {
  test.each([
    ['', /enter the server address/i, /alex@203\.0\.113\.10/],
    ['https://my-server.com', /connects with SSH/, /alex@203\.0\.113\.10/],
    ['http://192.168.1.20:8765', /connects with SSH/, /alex@203\.0\.113\.10/],
    ['https://localhost:8765', /connects with SSH/, /alex@203\.0\.113\.10/],
    ['alex:secret@my-server.com', /password/, /leave it out/i],
    ['ssh://alex:secret@my-server.com', /password/, /leave it out/i],
    ['my server', /can't use/, /alex@203\.0\.113\.10/],
    ['alex@my-server.com:port', /can't use/, /alex@203\.0\.113\.10/],
    ['alex@my-server.com:0', /can't use/, /alex@203\.0\.113\.10/],
    ['alex@my-server.com:65536', /can't use/, /alex@203\.0\.113\.10/],
    ['localhost:8765/some/page', /can't use/, /alex@203\.0\.113\.10/],
    ['-oProxyCommand=calc', /can't use/, /alex@203\.0\.113\.10/],
    ['alex@-oProxyCommand=calc', /can't use/, /alex@203\.0\.113\.10/],
    ['-l@my-server.com', /can't use/, /alex@203\.0\.113\.10/],
    ['alex@my-server.com;calc', /can't use/, /alex@203\.0\.113\.10/],
    ['alex@$(calc)', /can't use/, /alex@203\.0\.113\.10/],
    ['alex@my-server.com\ncalc', /can't use/, /alex@203\.0\.113\.10/],
    ['ftp://localhost', /can't use/, /alex@203\.0\.113\.10/],
  ])('%s', async (typed, summary, nextStep) => {
    const { connection, failure } = connectTo({ address: typed });

    const problem = await failure();

    expect(connection.server).toBeNull();
    expect(problem.summary).toMatch(summary);
    expect(problem.nextStep).toMatch(nextStep);
    expect(problem.field).toBe('address');
  });
});
