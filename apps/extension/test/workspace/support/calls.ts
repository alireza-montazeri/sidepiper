import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ServerEvent, SessionSummary, ToolCallEvent, ToolResult } from '@sidepiper/protocol';
import { onTestFinished } from 'vitest';
import { until } from '../../../../../test/support/clock';
import { Connection } from '../../../src/connection/connection';
import { HandledCalls } from '../../../src/workspace/handledCalls';
import type { SavedRequests } from '../../../src/workspace/openRequests';
import { ToolCallControl, type ProjectFolder } from '../../../src/workspace/toolCallControl';
import { startScriptedServer } from '../../panel/support/scriptedServer';
import { openProject, type Files } from './project';

/** One window with these files open, connected to a server whose every word the test decides. */
export async function openCalls(files: Files) {
  const { folder, changes, around } = await openProject(files);
  const server = await startScriptedServer();
  let started = 0;
  let folderNow: ProjectFolder = { status: 'ready', path: folder };
  let kept: SavedRequests | null = null;
  let stop = (): Promise<void> => Promise.resolve();
  onTestFinished(() => stop());
  const start = async () => {
    const control = new ToolCallControl({
      project: 'project-one',
      folder: () => {
        started += 1;
        return folderNow;
      },
      hasUnsavedChanges: () => false,
      askBeforeEveryChange: () => false,
      changes,
      handledCalls: await HandledCalls.open(join(around, 'handled-calls.json')),
      onChange: () => undefined,
      openRequests: {
        load: () => kept,
        save: (requests) => (kept = structuredClone(requests)),
      },
      request: (request) => connection.request(request),
    });
    let isConnected = false;
    const connection = new Connection({
      address: server.url,
      key: server.key,
      project: 'project-one',
      keepTrying: true,
      onState: ({ status }) => (isConnected = status === 'connected'),
      onEvent: (event) => {
        control.onEvent(event);
      },
    });
    stop = () => {
      connection.close();
      return control.dispose();
    };
    control.useServer(server.url);
    connection.open();
    await until(() => isConnected);
    return control;
  };
  return {
    server,
    folder,
    /** The folder around the project, where a test can put files beside it. VS Code's storage for the window is in it too. */
    around,
    /** What Claude changed, and what was there before. */
    changes,
    /** As when the user closes the folder, or takes the trust in it away. */
    changeFolder: (changed: ProjectFolder) => {
      folderNow = changed;
    },
    control: await start(),
    /** As after a restart of VS Code: only what it keeps for the folder is still there. */
    restart: async () => {
      await stop();
      return start();
    },
    /** How many calls have been begun: the folder is asked for once, at the start of each. */
    started: () => started,
    /** Offers a call, takes the next result as a server does, and returns it. */
    answerTo: async (call: ToolCallEvent) => {
      server.push(call);
      const result = await server.next('POST', '/v1/tool-results');
      result.answer(200, {});
      return result.body as ToolResult;
    },
  };
}

/** What the server says about a Code conversation whose request started or ended at this time. */
export function aboutCode(id: string, status: SessionSummary['status'], updated: number): Extract<ServerEvent, { type: 'session' }> {
  const session = { id, title: 'What is this?', mode: 'code', model: 'haiku', status, lastRequest: 'none', created: 1, updated } as const;
  return { type: 'session', sessionId: id, rev: updated, session };
}

export function read(sessionId: string, path: string): ToolCallEvent {
  return { type: 'tool_call', sessionId, callId: randomUUID(), tool: 'read_file', args: { path } };
}

export function remove(sessionId: string, path: string): ToolCallEvent {
  return { type: 'tool_call', sessionId, callId: randomUUID(), tool: 'delete_file', args: { path } };
}

/** Takes far longer than the network does, in a project with SLOW_TO_SEARCH. */
export function slowSearch(sessionId: string): ToolCallEvent {
  return { type: 'tool_call', sessionId, callId: randomUUID(), tool: 'search_text', args: { text: 'albatross' } };
}

export const SLOW_TO_SEARCH: Files = Object.fromEntries(['a', 'b'].map((name) => [`${name}.log`, `${'x'.repeat(4 * 1024 * 1024)}\nalbatross`]));
