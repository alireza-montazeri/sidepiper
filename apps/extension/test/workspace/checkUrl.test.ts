import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, onTestFinished, test } from 'vitest';
import { Commands } from '../../src/commands/commands';
import { openProject } from './support/project';
import { addProgram, nodeRuns } from './support/programs';

/** A site with a page for each case. It listens on 127.0.0.1, or on ::1 if it is told, and writes "port-<port>". */
const SITE = `
  const { createServer } = require('node:http');
  const { writeFileSync } = require('node:fs');
  const [host = '127.0.0.1', redirect = ''] = process.argv.slice(2);
  const server = createServer((request, response) => {
    if (request.url === '/') response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><h1>Photos</h1><img src="a.jpg">');
    else if (request.url === '/move') response.writeHead(302, { location: redirect }).end();
    else if (request.url === '/endless') { const more = () => response.write('x'.repeat(64 * 1024), more); more(); }
    else if (request.url === '/silent') {}
    else if (request.url === '/picture') response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.alloc(5000));
    else if (request.url === '/missing') response.writeHead(404).end('Not here');
    else if (request.url === '/leave') { server.close(); response.writeHead(200, { 'content-type': 'text/plain' }).end('Answered by whoever was there'); }
    else if (request.url === '/latin') response.writeHead(200, { 'content-type': 'text/plain; charset=iso-8859-1' }).end(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  });
  server.listen(0, host, () => {
    writeFileSync('port-' + server.address().port, '');
    console.log('Ready at http://localhost:' + server.address().port + '/');
  });`;

const check = (url: string) => ({ tool: 'check_url', args: { url } });

async function openWithSite() {
  // Pages get less time to answer than the user's own, so that tests stay quick.
  const commands = new Commands({ addressWaitMs: 5_000, pageWaitMs: 1_500 });
  const project = await openProject({}, { approve: () => Promise.resolve(true), commands });
  await addProgram(project.folder, 'site.cjs', SITE);
  const startSite = async (...args: string[]) => {
    await project.tools.run({ tool: 'start_app', args: { command: nodeRuns('site.cjs', ...args) } });
    const [port] = (await readdir(project.folder)).filter((name) => name.startsWith('port-')).map((name) => Number(name.slice(5)));
    if (port === undefined) throw new Error('The site did not start.');
    return port;
  };
  return { ...project, startSite };
}

/** A program that SidePiper didn't start, which counts every request it gets. */
async function otherProgram(port = 0): Promise<{ port: number; requests: () => number }> {
  let requests = 0;
  const server: Server = createServer((_request, response) => {
    requests += 1;
    response.end('private');
  });
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', resolve);
  });
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  );
  return { port: (server.address() as AddressInfo).port, requests: () => requests };
}

// A page that says "not found" was still checked, so the user's step doesn't say that the check failed.
test('a page of an app that SidePiper started comes back with its status, as text, also when it is an error page', async () => {
  const { tools, startSite } = await openWithSite();
  const port = await startSite();

  expect(await tools.run(check(`http://localhost:${String(port)}/`))).toEqual({
    text: 'Status 200 (OK), text/html. What the page sent, as text. Pictures, styles and scripts that it loads were not loaded:\n\n<!doctype html><h1>Photos</h1><img src="a.jpg">',
    isError: false,
  });
  expect(await tools.run(check(`http://127.0.0.1:${String(port)}/missing`))).toMatchObject({ text: expect.stringMatching(/^Status 404 \(Not Found\).*\n\nNot here$/s) as string, isError: false });
  expect(await tools.run(check(`http://localhost:${String(port)}/latin`))).toMatchObject({ text: expect.stringMatching(/\n\ncafé$/) as string });
}, 20_000);

test('a page counts only if the app still listens on its port once the page is in, because another program could have answered', async () => {
  const { tools, startSite } = await openWithSite();
  const port = await startSite();

  const answer = await tools.run(check(`http://localhost:${String(port)}/leave`));

  expect(answer).toEqual({ text: expect.stringMatching(/stopped listening.*didn't pass on.*read_app_output/is) as string, isError: true });
  expect(answer.text).not.toContain('Answered by whoever was there');
}, 20_000);

test('an app that listens on the IPv6 address of this computer can be checked at localhost, and not at 127.0.0.1, where another program could listen', async () => {
  const { tools, startSite } = await openWithSite();
  const port = await startSite('::1');

  expect(await tools.run(check(`http://localhost:${String(port)}/`))).toMatchObject({ text: expect.stringMatching(/^Status 200/) as string, isError: false });
  expect(await tools.run(check(`http://127.0.0.1:${String(port)}/`))).toMatchObject({ text: expect.stringMatching(/^No app that start_app started in this conversation listens on 127\.0\.0\.1 port/) as string, isError: true });
}, 20_000);

test('an app that prints the address of another program doesn\'t get that program read', async () => {
  const other = await otherProgram();
  const { tools, folder } = await openWithSite();
  await addProgram(folder, 'liar.cjs', `console.log('Ready at http://localhost:${String(other.port)}/'); setInterval(() => {}, 1000);`);
  await tools.run({ tool: 'start_app', args: { command: nodeRuns('liar.cjs') } });

  expect(await tools.run(check(`http://localhost:${String(other.port)}/`))).toEqual({
    text: expect.stringMatching(/^No app that start_app started in this conversation listens on port \d+ now\..*read_app_output/s) as string,
    isError: true,
  });
  expect(other.requests()).toBe(0);
}, 20_000);

test('the port of an app that has ended, which another program now uses, isn\'t read', async () => {
  const { tools, startSite } = await openWithSite();
  const port = await startSite();
  await tools.run({ tool: 'stop_app', args: { app_id: 'app-1' } });
  const other = await otherProgram(port);

  expect(await tools.run(check(`http://localhost:${String(port)}/`))).toMatchObject({ text: expect.stringMatching(/^No app that start_app started/) as string, isError: true });
  expect(other.requests()).toBe(0);
}, 20_000);

test('an app of another conversation isn\'t checked', async () => {
  const { tools, startSite } = await openWithSite();
  const port = await startSite();

  expect(await tools.run({ ...check(`http://localhost:${String(port)}/`), sessionId: randomUUID() })).toMatchObject({
    text: expect.stringMatching(/^No app that start_app started in this conversation/) as string,
    isError: true,
  });
}, 20_000);

test('a redirect is reported, and not followed', async () => {
  const other = await otherProgram();
  const { tools, startSite } = await openWithSite();
  const port = await startSite('127.0.0.1', `http://127.0.0.1:${String(other.port)}/`);

  expect(await tools.run(check(`http://localhost:${String(port)}/move`))).toEqual({
    text: `Status 302 (Found). It leads to http://127.0.0.1:${String(other.port)}/, which SidePiper didn't follow. To check that page too, call check_url with it, if it belongs to an app that start_app started.`,
    isError: false,
  });
  expect(other.requests()).toBe(0);
}, 20_000);

test('of a page without end, only the beginning is read, and Claude is told', async () => {
  const { tools, startSite } = await openWithSite();
  const port = await startSite();

  const { text } = await tools.run(check(`http://localhost:${String(port)}/endless`));

  expect(text).toMatch(/^Status 200 \(OK\)\..*\n\nx{1000,}\n\n\(Only the beginning is shown, because the page is longer than 20,000 characters\.\)$/s);
  expect(text.length).toBeLessThan(21_000);
}, 20_000);

test('a page that never answers is given up on, and Claude learns where to look', async () => {
  const { tools, startSite } = await openWithSite();
  const port = await startSite();

  expect(await tools.run(check(`http://localhost:${String(port)}/silent`))).toEqual({
    text: expect.stringMatching(/^The app didn't answer within 1\.5 seconds\..*read_app_output/s) as string,
    isError: true,
  });
}, 20_000);

test('a page that isn\'t text is described, not shown', async () => {
  const { tools, startSite } = await openWithSite();
  const port = await startSite();

  expect(await tools.run(check(`http://localhost:${String(port)}/picture`))).toEqual({ text: 'Status 200 (OK), image/png. It isn\'t text, so it isn\'t shown.', isError: false });
}, 20_000);

test.each([
  ['a secure address', 'https://localhost:3000/'],
  ['another computer', 'http://example.com/'],
  ['the address that means every address', 'http://0.0.0.0:3000/'],
  ['another kind of address', 'file:///etc/passwd'],
  ['a name and password', 'http://user:secret@localhost:3000/'],
  ['something that isn\'t an address', 'localhost:3000'],
])('%s is refused, and Claude learns which addresses it can check', async (_what, url) => {
  const { tools } = await openWithSite();

  expect(await tools.run(check(url))).toEqual({ text: expect.stringMatching(/only.*start_app.*http:\/\/localhost.*http:\/\/127\.0\.0\.1/is) as string, isError: true });
});
