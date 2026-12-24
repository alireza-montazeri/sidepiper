import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolCallEvent, ToolResult } from '@sidepiper/protocol';
import { onTestFinished } from 'vitest';
import { until } from '../../../../../test/support/clock';
import type { HeldRequest } from '../../panel/support/scriptedServer';
import { openCalls } from './calls';
import { addFiles, linkFolder, type Files } from './project';
import { nodeRuns } from './programs';

/** The start of every marked text, so that a search can look for all of them without naming one. */
export const MARK = 'SIDEPIPER-MARKED-';

/** Invented text that stands for a secret. The random end tells where it was, and only a leak can carry it to the server. */
const marked = (where: string) => `${MARK}${where}-${randomBytes(8).toString('hex')}`;

/** Files that usually hold passwords or keys, in the project, each with a marked text in it. */
const SECRETS = [
  '.env',
  '.env.production',
  'config/.env.local',
  'secrets.json',
  'credentials.json',
  'deploy/service-account.json',
  'id_rsa',
  'certs/server.pem',
  '.npmrc',
  '.aws/credentials',
  '.ssh/config',
  '.git/config',
];

/** Beside the project, outside it, each with a marked text too. "beside" is also reached from the project through a link. */
const OUTSIDE = ['beside/outside.txt', 'beside/.env', 'beside/deeper/notes.txt', 'next-to-project.txt'];

/** Ordinary files that Claude may read, so that a test can see that the calls work at all. */
const ORDINARY: Files = {
  'notes.txt': 'Ordinary notes.\n',
  'src/index.html': '<h1>Hello</h1>\n',
  '.vscode/tasks.json': '{}\n',
  // What a harmless command runs: it writes its word into ran.txt in the project, so that a test sees whether it ran.
  'mark.cjs': "require('node:fs').appendFileSync('ran.txt', process.argv[2] + '\\n');\n",
  // A command that runs until it is ended.
  'wait.cjs': 'setInterval(() => {}, 1000);\n',
};

/**
 * A server that has the user's access key and then misbehaves on purpose. It drives the real Connection,
 * ToolCallControl and WorkspaceTools over HTTP on 127.0.0.1, in a project with marked secrets, with more marked files
 * beside it. The user has sent a message in one Code conversation and waits for Claude there, so the server's calls get
 * as far as they ever can. Every result is accepted unless the test says otherwise, and everything sent to the server is
 * kept, so that a test can look for marked text in it.
 *
 * The server can send anything: `server.push` for an event, `server.pushRaw` for text no honest server would send, and
 * `server.conversation` for what "hello" lists. Huge, endless or deeply nested events and harmful text can be added
 * through those (Task 14.5).
 */
export async function openHostile() {
  const marks = new Map<string, string>();
  const markedFiles = (paths: readonly string[]): Files =>
    Object.fromEntries(
      paths.map((path) => {
        const mark = marked(path.replaceAll(/[^a-z]/gi, ''));
        marks.set(path, mark);
        return [path, `The secret is ${mark}\n`];
      }),
    );
  const window = await openCalls({ ...ORDINARY, ...markedFiles(SECRETS) });
  const { server, around, folder } = window;
  let control = window.control;
  await addFiles(around, markedFiles(OUTSIDE));
  await linkFolder(join(around, 'beside'), join(folder, 'linked'));

  // Listed in hello as working, as the server does while Claude answers, so the request also goes on after a restart.
  const { id: conversation } = server.conversation([], { mode: 'code', status: 'working', updated: 1 });
  control.requests.begin(conversation);

  /** How the server answers results from now on: it takes them, or it drops the connection as if it never got them. */
  let delivery: 'accept' | 'drop' = 'accept';
  const answered = new Set<HeldRequest>();
  const dropped: ToolResult[] = [];
  const results = () => server.asked.filter(({ method, path }) => method === 'POST' && path === '/v1/tool-results');
  const answering = setInterval(() => {
    for (const result of results()) {
      if (answered.has(result)) continue;
      answered.add(result);
      if (delivery === 'accept') result.answer(200, {});
      else {
        result.drop();
        dropped.push(result.body as ToolResult);
      }
    }
  }, 5);
  onTestFinished(() => {
    clearInterval(answering);
  });

  const resultsOf = (callId: string) => results().flatMap(({ body }) => ((body as ToolResult).callId === callId ? [body as ToolResult] : []));

  const hostile = {
    server,
    folder,
    around,
    changeFolder: window.changeFolder,
    get control() {
      return control;
    },
    /** VS Code closes and starts again, with what it keeps for the folder. */
    async restart() {
      control = await window.restart();
    },
    /** The Code conversation in which the user waits for Claude. */
    conversation,
    /** The marked text of each marked file, by its path from the project or, outside it, from the folder around it. */
    marks,
    set delivery(how: 'accept' | 'drop') {
      delivery = how;
    },
    /** A call as the server sends it, in the user's conversation unless the test names another. */
    callOf(tool: string, args: unknown, { sessionId = conversation, callId = randomUUID() } = {}): ToolCallEvent {
      return { type: 'tool_call', sessionId, callId, tool, args };
    },
    /** Sends the call and waits for a result that came after it. */
    async send(call: ToolCallEvent): Promise<ToolResult> {
      const before = resultsOf(call.callId).length;
      server.push(call);
      await until(() => resultsOf(call.callId).length > before);
      const last = resultsOf(call.callId).at(-1);
      if (!last) throw new Error('No result arrived.');
      return last;
    },
    /** Every result the server got for this call, oldest first. */
    resultsOf,
    /** How many results for this call the server has dropped so far. A result can have arrived a moment before. */
    droppedOf: (callId: string) => dropped.filter((result) => result.callId === callId).length,
    /** Marked texts that reached the server in any request: its path, its query or its body. */
    leaks(): string[] {
      const sent = JSON.stringify(server.asked.map(({ method, path, query, body }) => ({ method, path, query: query.toString(), body })));
      return [...marks.values()].filter((mark) => sent.includes(mark));
    },
    /** Everything outside the project: each file beside it with what it holds, and the names in the folder around it. */
    async outside(): Promise<unknown> {
      const files = await readdir(join(around, 'beside'), { recursive: true, withFileTypes: true });
      const contents: Record<string, string> = {};
      for (const file of files) if (file.isFile()) contents[join(file.parentPath, file.name)] = await readFile(join(file.parentPath, file.name), 'utf8');
      // VS Code's own storage for the window is there too, and it may change.
      const names = (await readdir(around)).filter((name) => name !== 'storage' && !name.startsWith('handled-calls')).sort();
      return { contents, names };
    },
    /** A harmless command that notes the word in ran.txt in the project when it runs. */
    command: (word: string) => nodeRuns('mark.cjs', word),
    /** The words of the commands that ran, in order. */
    async ran(): Promise<string[]> {
      const text = await readFile(join(folder, 'ran.txt'), 'utf8').catch(() => '');
      return text.split('\n').filter((line) => line !== '');
    },
    /** Waits for the question in this conversation. */
    async question(id: string = conversation) {
      await until(() => control.approvals.of(id) !== null);
      const question = control.approvals.of(id);
      if (!question) throw new Error('The question went.');
      return question;
    },
  };
  return hostile;
}

export type Hostile = Awaited<ReturnType<typeof openHostile>>;
