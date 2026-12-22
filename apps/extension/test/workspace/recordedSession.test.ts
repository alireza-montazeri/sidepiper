import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SessionAnswerSchema, type ToolCallEvent } from '@sidepiper/protocol';
import { expect, onTestFinished, test } from 'vitest';
import { until } from '../../../../test/support/clock';
import { captureOutput } from '../../../server/test/support/captureOutput';
import { openHostile, type Hostile } from './support/hostile';
import { recordConnections } from './support/connections';
import { addProgram, nodeRuns } from './support/programs';
import { openServerAndFolder, type Window } from './support/window';

/**
 * Where data goes (Task 14.10). Every connection that this process opens during a whole session is recorded, however
 * it is made. Only two kinds may appear: the configured server, and an app that SidePiper started on this computer.
 */

const CODE = { project: 'project-one', mode: 'code', env: { system: process.platform === 'win32' ? 'windows' : 'linux' } };

/** An app that listens on any free port of 127.0.0.1 and writes "port-<port>" into its folder. Its page says the first argument, and /move leads to the second. */
const SITE = `
  const { createServer } = require('node:http');
  const { writeFileSync } = require('node:fs');
  const [page, elsewhere] = process.argv.slice(2);
  const server = createServer((request, response) => {
    if (request.url === '/move') response.writeHead(302, { location: elsewhere }).end();
    else response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(page);
  });
  server.listen(0, '127.0.0.1', () => writeFileSync('port-' + server.address().port, ''));`;

/** The port of the app that start_app started in this folder. */
async function appPort(folder: string): Promise<number> {
  await until(async () => (await readdir(folder)).some((name) => name.startsWith('port-')));
  const [port] = (await readdir(folder)).filter((name) => name.startsWith('port-')).map((name) => Number(name.slice(5)));
  if (port === undefined) throw new Error('The app did not start.');
  return port;
}

/** A server on this computer that SidePiper didn't start, which counts what reaches it. */
async function someoneElse(): Promise<{ readonly url: string; readonly requests: () => number }> {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    response.end('private');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, requests: () => requests };
}

/** Starts a Code conversation and sends a message, both through the window's own connection, as the panel does. */
async function sayThroughWindow(window: Window, text: string, id?: string): Promise<string> {
  const conversation = id ?? (await window.request({ method: 'POST', path: '/v1/sessions?project=project-one', body: CODE, answer: SessionAnswerSchema })).session.id;
  const message = window.control.requests.begin(conversation);
  const { session } = await window.request({ method: 'POST', path: `/v1/sessions/${conversation}/messages?project=project-one`, body: { text }, answer: SessionAnswerSchema });
  message.arrived(session);
  return conversation;
}

const marked = (what: string) => `SIDEPIPER-MARKED-${what}-${randomBytes(8).toString('hex')}`;

/** Invented texts that stand for what must never be printed. Some have letters that change when they are URL-encoded. */
function marks() {
  return {
    key: `SIDEPIPER-MARKED-KEY-${randomBytes(11).toString('hex')}`,
    first: `${marked('message')} é/ü & ?`,
    second: `${marked('message')} %20 + =`,
    reply: marked('reply'),
    file: `${marked('file')} ä/ö`,
    written: `${marked('written')} ß?`,
    output: marked('output'),
    page: marked('page'),
  };
}

type Marks = ReturnType<typeof marks>;

/**
 * A whole session through the window's own connection: chat, a file read and one written, a command, an app, a reconnect
 * and `check_url`. Claude ends by crashing, so that the server has something to print.
 */
async function wholeSession(mark: Marks) {
  const { chat, relay, folder, openWindow } = await openServerAndFolder(
    {
      replies: {
        [mark.first]: [
          { write: mark.reply },
          { call: { tool: 'read_file', args: { path: 'notes.txt' } } },
          { call: { tool: 'write_file', args: { path: 'new.txt', content: `${mark.written}\n` } } },
          { call: { tool: 'run_command', args: { command: nodeRuns('print.cjs') } } },
          { call: { tool: 'start_app', args: { command: nodeRuns('site.cjs', mark.page, 'http://127.0.0.1:1/') } } },
          { write: 'Done.' },
        ],
      },
    },
    { 'notes.txt': `${mark.file}\n`, 'print.cjs': `console.log(${JSON.stringify(mark.output)});\n`, 'site.cjs': SITE },
    { key: mark.key },
  );
  const window = await openWindow();
  const id = await sayThroughWindow(window, mark.first);
  await window.answer(id, true);
  await window.answer(id, true);
  await chat.client.ended(id);
  const port = await appPort(folder);

  relay.cut();
  await chat.imitate({
    replies: {
      [mark.second]: [
        { call: { tool: 'check_url', args: { url: `http://localhost:${String(port)}/` } } },
        { call: { tool: 'search_text', args: { text: 'SIDEPIPER' } } },
        { call: { tool: 'list_files', args: {} } },
        { call: { tool: 'stop_app', args: { app_id: 'app-1' } } },
        { write: mark.reply },
        'crash',
      ],
    },
  });
  await sayThroughWindow(window, mark.second, id);
  await chat.client.ended(id, 2);
  return { chat, relay, port };
}

test('a whole session with chat, files, commands, an app and a reconnect reaches only the configured server and the app', async () => {
  const recording = recordConnections();
  const mark = marks();
  const { chat, relay, port } = await wholeSession(mark);

  const received = await chat.claude.received();
  expect(received.map(({ tool, isError }) => ({ tool, isError })), 'every call worked').toEqual(
    ['read_file', 'write_file', 'run_command', 'start_app', 'check_url', 'search_text', 'list_files', 'stop_app'].map((tool) => ({ tool, isError: false })),
  );
  expect(received.find(({ tool }) => tool === 'check_url')?.text).toContain(mark.page);
  // The relay and the test, which stands in for the panel, reach the server behind the relay. It is the same server.
  expect(await recording.elsewhere({ servers: [new URL(relay.url), new URL(chat.server.url)], appPorts: [port] })).toEqual([]);
  expect(recording.opened.some(({ tried }) => tried.some((place) => place.port === port)), 'the app was reached, so the recording sees more than the server').toBe(true);
}, 60_000);

/** Each way a text could be written in a log: as it is, URL-encoded, in JSON, and in base64 wherever it starts. */
function forms(text: string): string[] {
  const bytes = Buffer.from(text);
  const base64 = [0, 1, 2].flatMap((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64');
    // Only the characters that come from the text alone, without what stands before or after it.
    const exact = encoded.slice(offset === 0 ? 0 : 4, Math.floor((offset + bytes.length) / 3) * 4);
    return [exact, exact.replaceAll('+', '-').replaceAll('/', '_')];
  });
  return [text, encodeURIComponent(text), encodeURI(text), JSON.stringify(text).slice(1, -1), ...base64];
}

test('a whole session leaves no access key, message, file or output in what the server or the extension prints', async () => {
  const printed = captureOutput();
  const mark = marks();
  const { chat } = await wholeSession(mark);
  const received = await chat.claude.received();
  expect(received.find(({ tool }) => tool === 'read_file')?.text, 'the marked file was read').toContain(mark.file);
  expect(received.find(({ tool }) => tool === 'run_command')?.text, 'the marked output was printed').toContain(mark.output);

  const log = printed();
  expect(log, 'the server printed something, so the test sees what it prints').toContain('Claude was lost during a reply');
  const found = Object.entries(mark).flatMap(([what, text]) => forms(text).filter((form) => log.includes(form)).map((form) => `${what}: ${form}`));
  expect(found).toEqual([]);
}, 60_000);

/** Sends a call that asks the user, answers yes, and waits for its result. */
async function allowed(hostile: Hostile, call: ToolCallEvent) {
  hostile.server.push(call);
  hostile.control.approvals.answer((await hostile.question()).id, true);
  await until(() => hostile.resultsOf(call.callId).length > 0);
  return hostile.resultsOf(call.callId)[0];
}

test('a session with a hostile server reaches only that server and the app it asked SidePiper to start, however it writes other addresses', async () => {
  const recording = recordConnections();
  const other = await someoneElse();
  const hostile = await openHostile();
  const { server } = hostile;
  await addProgram(hostile.folder, 'site.cjs', SITE);
  const serverPort = new URL(server.url).port;

  expect(await hostile.send(hostile.callOf('read_file', { path: 'notes.txt' }))).toMatchObject({ isError: false });
  expect(await hostile.send(hostile.callOf('read_file', { path: '.env' }))).toMatchObject({ isError: true });
  expect(await hostile.send(hostile.callOf('write_file', { path: 'new.txt', content: 'New.\n' }))).toMatchObject({ isError: false });
  expect(await allowed(hostile, hostile.callOf('run_command', { command: hostile.command('one') }))).toMatchObject({ isError: false });
  expect(await allowed(hostile, hostile.callOf('start_app', { command: nodeRuns('site.cjs', 'The-app-is-here.', `${other.url}/`) }))).toMatchObject({ isError: false });
  const port = await appPort(hostile.folder);
  expect(await hostile.send(hostile.callOf('check_url', { url: `http://localhost:${String(port)}/` }))).toMatchObject({ text: expect.stringContaining('The-app-is-here.') as string });
  expect(await hostile.send(hostile.callOf('check_url', { url: `http://localhost:${String(port)}/move` })), 'a redirect is not followed').toMatchObject({ isError: false });

  server.dropStreams();
  await until(() => server.streams === 0);
  await until(() => server.streams === 1);

  const otherPort = new URL(other.url).port;
  for (const url of [
    `${other.url}/`,
    `http://localhost:${otherPort}/`,
    `http://[::1]:${otherPort}/`,
    `http://127.1:${otherPort}/`,
    `${server.url}/v1/health`,
    `http://localhost:${serverPort}/v1/health`,
    `http://0x7f000001:${serverPort}/v1/health`,
    `http://127.0.0.1.nip.io:${serverPort}/v1/health`,
    `http://localhost:${serverPort}@example.com/v1/health`,
    'http://example.com/',
    'https://example.com/',
    `ws://localhost:${otherPort}/`,
  ]) {
    expect(await hostile.send(hostile.callOf('check_url', { url })), url).toMatchObject({ isError: true });
  }

  expect(await recording.elsewhere({ servers: [new URL(server.url)], appPorts: [port] })).toEqual([]);
  expect(other.requests(), 'the program SidePiper didn\'t start got nothing').toBe(0);
  expect(recording.opened.some(({ tried }) => tried.some((place) => place.port === port)), 'the app was reached').toBe(true);
}, 60_000);
