import type { ProjectId, ServerEvent, ToolCallEvent } from '@sidepiper/protocol';
import * as z from 'zod';
import { RefusedError } from '../connection/answers';
import type { Request } from '../connection/connection';
import { WorkspaceTools, type ToolCall, type ToolOutcome, type WorkspaceToolsOptions } from './workspaceTools';

/** The folder open in VS Code, and whether Claude may work on it. With several folders open, the first one counts. */
export type ProjectFolder =
  | { readonly status: 'ready'; readonly path: string }
  | { readonly status: 'noFolder' }
  /** On another computer, or not made of files, such as a repository opened from GitHub. */
  | { readonly status: 'notLocal' }
  /** The user hasn't told VS Code to trust it. */
  | { readonly status: 'restricted' };

export interface ToolCallControlOptions {
  readonly project: ProjectId;
  /** Asked again for every call, because the folder and its trust can change while Claude works. */
  readonly folder: () => ProjectFolder;
  readonly hasUnsavedChanges: NonNullable<WorkspaceToolsOptions['hasUnsavedChanges']>;
  /** Throws a ProblemError. */
  readonly request: <Answer>(request: Request<Answer>) => Promise<Answer>;
}

interface Handled {
  readonly call: ToolCallEvent;
  readonly stop: AbortController;
  /**
   * Waits to be sent. Null while the call is being carried out, and again once the server has it. The call stays known
   * even then, because the server may have offered it once more just before the result arrived.
   */
  outcome: ToolOutcome | null;
  /** Only the newest attempt to send the result goes on trying. */
  attempt: number;
  retry: NodeJS.Timeout | undefined;
  retryWait: number;
}

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 30_000;

/** For Claude, which should tell the user. */
const NOT_READY: Record<Exclude<ProjectFolder['status'], 'ready'>, string> = {
  noFolder: "No folder is open in the user's VS Code, so there is no project to look at. Ask the user to open their project's folder.",
  notLocal: "The folder open in the user's VS Code isn't on their own computer, so SidePiper can't reach it. Ask the user to open a folder on their computer.",
  restricted: "The user hasn't told VS Code to trust this folder, so SidePiper can't read it. Ask the user to trust it in VS Code if they know where it comes from.",
};

const FAILED: ToolOutcome = {
  text: "Something went wrong on the user's computer, so this couldn't be done. Try it once more. If it fails again, tell the user, and go on without it.",
  isError: true,
};

/**
 * Carries out the calls that the server passes on from Claude, each one once, and brings back what came of it. The
 * server offers a call again after every reconnect until it has the result, and then gets the one from before.
 */
export class ToolCallControl {
  readonly #options: ToolCallControlOptions;
  readonly #handled = new Map<string, Handled>();
  #server: string | null = null;

  constructor(options: ToolCallControlOptions) {
    this.#options = options;
  }

  /** Call after every change of the connection. What one server asked for never goes to another. */
  useServer(address: string | null): void {
    if (address === this.#server) return;
    this.#server = address;
    this.close();
  }

  onEvent(event: ServerEvent): void {
    switch (event.type) {
      case 'hello':
        for (const id of this.#handled.keys()) if (!event.unansweredCallIds.includes(id)) this.#forget(id);
        break;
      case 'tool_call':
        this.#onCall(event);
        break;
      case 'tool_cancel':
        this.#forget(event.callId);
        break;
      default:
        break;
    }
  }

  /** Stops whatever is being done. */
  close(): void {
    for (const id of this.#handled.keys()) this.#forget(id);
  }

  #onCall(call: ToolCallEvent): void {
    const known = this.#handled.get(call.callId);
    if (!known) {
      const handled: Handled = {
        call,
        stop: new AbortController(),
        outcome: null,
        attempt: 0,
        retry: undefined,
        retryWait: FIRST_RETRY_MS,
      };
      this.#handled.set(call.callId, handled);
      void this.#carryOut(handled);
    } else if (known.outcome) {
      known.retryWait = FIRST_RETRY_MS;
      void this.#deliver(known, known.outcome);
    }
  }

  async #carryOut(handled: Handled): Promise<void> {
    const outcome = await this.#run(handled.call, handled.stop.signal).catch(() => FAILED);
    if (handled.stop.signal.aborted) return;
    handled.outcome = outcome;
    await this.#deliver(handled, outcome);
  }

  async #run(call: ToolCall, signal: AbortSignal): Promise<ToolOutcome> {
    const { folder: folderNow, hasUnsavedChanges } = this.#options;
    const folder = folderNow();
    if (folder.status !== 'ready') return { text: NOT_READY[folder.status], isError: true };
    return (await WorkspaceTools.open(folder.path, { hasUnsavedChanges })).run(call, signal);
  }

  /** Tries for as long as Claude waits. Without the result, Claude would wait for ever. */
  async #deliver(handled: Handled, { text, isError }: ToolOutcome): Promise<void> {
    clearTimeout(handled.retry);
    const attempt = ++handled.attempt;
    const { project, request } = this.#options;
    const { sessionId, callId } = handled.call;
    try {
      await request({
        method: 'POST',
        path: `/v1/tool-results?project=${project}`,
        body: { sessionId, callId, text, isError },
        answer: z.object({}),
      });
    } catch (error) {
      // Refused, because nobody waits for it any more.
      const isOver = error instanceof RefusedError && error.status === 404;
      if (!isOver) {
        if (attempt !== handled.attempt || handled.stop.signal.aborted) return;
        handled.retry = setTimeout(() => void this.#deliver(handled, { text, isError }), handled.retryWait);
        handled.retryWait = Math.min(handled.retryWait * 2, LONGEST_RETRY_MS);
        return;
      }
    }
    clearTimeout(handled.retry);
    handled.outcome = null;
  }

  #forget(id: string): void {
    const handled = this.#handled.get(id);
    if (!handled) return;
    this.#handled.delete(id);
    handled.stop.abort();
    clearTimeout(handled.retry);
  }
}
