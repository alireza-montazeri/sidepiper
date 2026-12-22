import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionAnswerSchema, type ProjectId } from '@sidepiper/protocol';
import { onTestFinished } from 'vitest';
import { createFakeClaude } from '../../../../../test/fake-claude/createFakeClaude';
import { until } from '../../../../../test/support/clock';
import { startRelay, type Relay } from '../../../../../test/support/relay';
import { Client } from '../../../../server/test/support/client';
import { openChat, startChat, type Chat, type Conversation } from '../../../../server/test/support/startChat';
import { temporaryFolder as serverFolder } from '../../../../server/test/support/testServer';
import { Connection, type Request } from '../../../src/connection/connection';
import { Changes } from '../../../src/workspace/changes';
import { HandledCalls } from '../../../src/workspace/handledCalls';
import type { SavedRequests } from '../../../src/workspace/openRequests';
import { ToolCallControl } from '../../../src/workspace/toolCallControl';
import { addFiles, temporaryFolder, type Files } from './project';

const CODE = { mode: 'code', env: { system: process.platform === 'win32' ? 'windows' : 'linux' } };

/** What VS Code keeps for a window between starts: its storage folder and what it saved for the workspace. */
export interface Kept {
  readonly storage: string;
  readonly requests: SavedRequests | null;
}

/** What a test can hook into, to act at a chosen moment of a call. */
export interface Hooks {
  /** Asked while a change is worked out, and again just before the file is replaced. True stops the change. */
  hasUnsavedChanges: (file: string) => boolean;
  /** After a change was made, before its result is noted or sent. */
  onChanged: () => void;
}

/** The real server with a Claude that replies like this, and the folder of a project with these files. A test can name the server's access key. */
export async function openServerAndFolder(scenario: Conversation, files: Files, { key }: { readonly key?: string } = {}) {
  const chat = key === undefined ? await startChat(scenario) : await startChatWithKey(scenario, key);
  const relay = await startRelay(chat.server.url);
  onTestFinished(() => relay.close());
  const around = await temporaryFolder();
  const folder = join(around, 'project');
  await mkdir(folder);
  await addFiles(folder, files);
  const place = { chat, relay, folder, around };
  return {
    relay,
    folder,
    /** The server and its Claude as they are now. */
    get chat(): Chat {
      return place.chat;
    },
    openWindow: (project: ProjectId = 'project-one') => openWindow(place, project),
    /** The server stops, properly or as by a crash, and starts again on its data. The relay then passes everything to it. */
    async restartServer(how: 'restart' | 'restartAfterCrash') {
      place.chat = await place.chat[how]();
      relay.retarget(place.chat.server.url);
    },
  };
}

/** As startChat, with a key file that the server finds when it starts. */
async function startChatWithKey(scenario: Conversation, key: string): Promise<Chat> {
  const dataDir = await serverFolder();
  await writeFile(join(dataDir, 'access-key'), `${key}\n`, { mode: 0o600 });
  return openChat(dataDir, await createFakeClaude(await serverFolder(), { signIn: 'subscription', ...scenario }));
}

/**
 * One window of VS Code with the project open: what carries out Claude's calls, connected through the relay. Its own
 * storage folder, as each workspace has.
 */
async function openWindow(place: { chat: Chat; relay: Relay; folder: string; around: string }, project: ProjectId) {
  const { chat, relay, folder, around } = place;
  const other = project === 'project-one' ? null : await Client.connect(chat.server, project);
  /** What the panel uses to ask the server: the same server as the window's connection, also after it started again. */
  const client = () => other ?? place.chat.client;
  const hooks: Hooks = { hasUnsavedChanges: () => false, onChanged: () => undefined };
  let kept: Kept = { storage: join(around, `storage-${project}`), requests: null };
  let control: ToolCallControl | undefined;
  let connection: Connection | undefined;
  let isConnected = false;

  const start = async (from: Kept) => {
    kept = from;
    const started = new ToolCallControl({
      project,
      folder: () => ({ status: 'ready', path: folder }),
      hasUnsavedChanges: (file) => hooks.hasUnsavedChanges(file),
      askBeforeEveryChange: () => false,
      changes: await Changes.open(join(kept.storage, 'changes')),
      handledCalls: await HandledCalls.open(join(kept.storage, 'handled-calls.json')),
      onChange: () => {
        hooks.onChanged();
      },
      openRequests: {
        load: () => kept.requests,
        save: (requests) => {
          kept = { ...kept, requests: structuredClone(requests) };
        },
      },
      request: (request) => opened.request(request),
    });
    const opened = new Connection({
      address: relay.url,
      key: chat.server.key,
      project,
      keepTrying: true,
      onState: ({ status }) => (isConnected = status === 'connected'),
      onEvent: (event) => {
        started.onEvent(event);
      },
    });
    control = started;
    connection = opened;
    started.useServer(relay.url);
    opened.open();
    await until(() => isConnected);
  };
  const stop = async () => {
    connection?.close();
    isConnected = false;
    await control?.dispose();
  };
  onTestFinished(stop);
  await start(kept);

  return {
    hooks,
    /** The window's storage folder, where VS Code keeps what SidePiper notes for the workspace. */
    get storage(): string {
      return kept.storage;
    },
    get control(): ToolCallControl {
      if (!control) throw new Error('The window is not open.');
      return control;
    },
    /** Sends a request through the window's own connection, as the panel's requests go. */
    request<Answer>(request: Request<Answer>): Promise<Answer> {
      if (!connection) throw new Error('The window is not open.');
      return connection.request(request);
    },
    /** A new Code conversation of this project. */
    start: () => client().start(CODE),
    /** Sends a message as the Code tab does: Claude may work in the project from here on. */
    async say(id: string, text: string) {
      const message = this.control.requests.begin(id);
      const answer = await client().ask('POST', `/v1/sessions/${id}/messages`, { text });
      message.arrived(SessionAnswerSchema.parse(answer.body).session);
    },
    /** Waits for the question in this conversation, and answers it. */
    async answer(id: string, decision: boolean) {
      await until(() => this.control.approvals.of(id) !== null);
      this.control.approvals.answer(this.control.approvals.of(id)?.id ?? '', decision);
    },
    /** What is on the disk now, as VS Code would find it if it ended at this moment. Copied at once, so that nothing changes it meanwhile. */
    snapshot(): Kept {
      const storage = join(around, `storage-${project}-${String(Date.now())}-${String(Math.random()).slice(2)}`);
      if (existsSync(kept.storage)) cpSync(kept.storage, storage, { recursive: true });
      else mkdirSync(storage);
      return { storage, requests: structuredClone(kept.requests) };
    },
    /** VS Code closes and starts again, with what it kept, or with what a snapshot found if it ended at once then. */
    async restart(from: Kept = kept) {
      await stop();
      await start(from);
    },
  };
}

export type Window = Awaited<ReturnType<typeof openWindow>>;
