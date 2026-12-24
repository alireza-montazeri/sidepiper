import { isToolName, TOOLS, type ProjectId, type ServerEvent, type ToolCallEvent, type ToolName } from '@sidepiper/protocol';
import * as z from 'zod';
import type { Kept } from '../chat/drafts';
import { Commands } from '../commands/commands';
import { RefusedError, StrangerError } from '../connection/answers';
import type { Request } from '../connection/connection';
import { Approvals } from './approvals';
import { AutoMode } from './autoMode';
import type { Changes } from './changes';
import type { HandledCall, HandledCalls } from './handledCalls';
import { OpenRequests, type SavedRequests } from './openRequests';
import { SeenFiles } from './seenFiles';
import { WorkspaceTools, type ToolOutcome, type WorkspaceToolsOptions } from './workspaceTools';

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
  /** Whether the user wants to be asked before every change, not only the risky ones. */
  readonly askBeforeEveryChange: () => boolean;
  /** Makes Claude's changes and keeps the originals. */
  readonly changes: Changes;
  /** Every call that changed or ran something, kept between starts of VS Code. */
  readonly handledCalls: HandledCalls;
  /** What the user has asked for and Claude hasn't finished, kept between starts of VS Code. */
  readonly openRequests: Kept<SavedRequests | null>;
  /** There is a new question, one is gone, or a file was changed. */
  readonly onChange: () => void;
  /** Throws a ProblemError. */
  readonly request: <Answer>(request: Request<Answer>) => Promise<Answer>;
  /** A tool failed in a way SidePiper didn't expect. Claude is told only that it failed. */
  readonly onFault?: (fault: ToolFault) => void;
}

/**
 * What the details for support keep of a fault: only SidePiper's own name for the tool, and the system's code. The
 * error's message can hold a path, and a tool's name from the server can be anything.
 */
export interface ToolFault {
  /** Null for a name that isn't one of SidePiper's tools. */
  readonly tool: ToolName | null;
  /** Such as EACCES. Null if the error had none. */
  readonly code: string | null;
}

/** The system's codes, such as EACCES, and Node.js's own, such as ERR_INVALID_ARG_VALUE. */
const SYSTEM_CODE = /^(E[A-Z0-9]{1,30}|ERR_[A-Z0-9_]{1,60})$/;

function faultOf(tool: string, error: unknown): ToolFault {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && SYSTEM_CODE.test(error.code) ? error.code : null;
  return { tool: isToolName(tool) ? tool : null, code };
}

/** A call whose result the server doesn't have yet. */
interface Handled extends Pick<ToolCallEvent, 'sessionId' | 'callId'> {
  /** The address of the server that offered it. A call belongs to its server, whatever its ID. */
  readonly server: string;
  /** Stops the work and its result. */
  readonly stop: AbortController;
  /** Stops only the work, because the user no longer waits for it. The result then says so. */
  readonly work: AbortController;
  /** Null until the call has been carried out or refused. */
  outcome: ToolOutcome | null;
  /** Only the newest attempt to send the result goes on trying. */
  attempt: number;
  retry: NodeJS.Timeout | undefined;
  retryWait: number;
}

/** Each search reads many files, in a process that VS Code's other extensions share. */
const MOST_AT_ONCE = 4;

/** Claude Code calls several reading tools at a time, in at most four conversations, and none of those may be refused. */
const MOST_WAITING = 100;

/**
 * Calls without a delivered result, refused ones included, and requests with a result at the same time. Past it, calls
 * are left out. Only a server that sends them without end gets there. An honest one offers a call again after it
 * reconnects.
 */
const MOST_UNDELIVERED = 200;

/** Delivered calls that are remembered. The server can only have offered one again just before its result arrived. */
const MOST_DELIVERED = 1_000;

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 30_000;

/** For Claude, which should tell the user. */
const NOT_READY: Record<Exclude<ProjectFolder['status'], 'ready'>, string> = {
  noFolder: "No folder is open in the user's VS Code, so there is no project to look at. Ask the user to open their project's folder.",
  notLocal: "The folder open in the user's VS Code isn't on their own computer, so SidePiper can't reach it. Ask the user to open a folder on their computer.",
  restricted: "The user hasn't told VS Code to trust this folder, so SidePiper can't read it. Ask the user to trust it in VS Code if they know where it comes from.",
};

const NOT_ASKED: ToolOutcome = {
  text: "The user isn't waiting for an answer in this conversation, so SidePiper on their computer didn't do this. Don't try it again. If something is still to be done, ask the user to send a new message.",
  isError: true,
};

const TOO_MANY: ToolOutcome = {
  text: "Too many calls are waiting on the user's computer, so this one wasn't done. Wait for the others, then try again with fewer at once.",
  isError: true,
};

const NOT_ACCEPTED: ToolOutcome = {
  text: "This was done on the user's computer, but the result wasn't accepted on its way to you. The same would happen again, so ask for a smaller part or another one, or go on without it and tell the user.",
  isError: true,
};

const FAILED: ToolOutcome = {
  text: "Something went wrong on the user's computer, so this couldn't be done. Try it once more. If it fails again, tell the user, and go on without it.",
  isError: true,
};

const LOST_NOTE: ToolOutcome = {
  text: "SidePiper on the user's computer lost its note of what it had done, so it doesn't know whether this was done before VS Code last closed. Carried out or not, its result is unknown. Check whether it took effect, for a file by reading it again, before you rely on it or ask for it again.",
  isError: true,
  interrupted: true,
};

/**
 * What Claude is told about a call that was begun before VS Code last closed, or before SidePiper left the server, and has
 * no result. A command or app is never run again for it (D-12). Null for a change to a file, which is worked out again:
 * the record of changes tells whether it was made, and if it wasn't, the user is asked again where that is needed.
 */
function cutOff({ tool, args }: ToolCallEvent): ToolOutcome | null {
  const ended = 'VS Code closed, or SidePiper left the server, before the result of this reached you';
  switch (tool) {
    case 'run_command':
      return {
        text: `${ended}. That ended the command if it still ran, so it may or may not have finished, and its result is unknown. Check whether it took effect before you rely on it. Don't run it again unless the user asks for it.`,
        isError: true,
        interrupted: true,
      };
    case 'start_app':
      return {
        text: `${ended}. That stopped the app if it had started, so it may or may not have finished starting, and its result is unknown. It doesn't run now. Ask the user whether to start it again.`,
        isError: true,
        interrupted: true,
      };
    case 'stop_app': {
      const app = typeof args === 'object' && args !== null && 'app_id' in args && typeof args.app_id === 'string' ? args.app_id : 'the app';
      return { text: `${ended}. That stops every app that SidePiper started, so ${app} has ended.`, isError: false };
    }
    default:
      return null;
  }
}

/**
 * The same, judged by the tool that was noted, because the server may offer the same ID as another tool. A call begun
 * as one tool is never carried out as another, also not a change to a file, which would otherwise be worked out again.
 */
function cutOffAs(recorded: HandledCall, call: ToolCallEvent): ToolOutcome | null {
  const noted = cutOff({ ...call, tool: recorded.tool });
  if (noted !== null || recorded.tool === call.tool) return noted;
  return {
    text: `VS Code closed, or SidePiper left the server, after this was begun as ${recorded.tool} and before its result reached you. It wasn't carried out again, so its result is unknown. Check whether it took effect before you rely on it, and don't ask for it again unless the user asks for it.`,
    isError: true,
    interrupted: true,
  };
}

/** About who asks, when, or where, so the same request may get another answer later. Any other 4xx is about what it holds. */
const MAY_PASS = new Set([401, 404, 407, 408, 425, 429]);

/** Whether the same result would be refused again. A firewall can do that too, if it doesn't like a file's contents. */
function isRefusedForGood(error: unknown): boolean {
  if (!(error instanceof RefusedError || error instanceof StrangerError)) return false;
  return error.status >= 400 && error.status < 500 && !MAY_PASS.has(error.status);
}

/**
 * Carries out the calls that the server passes on from Claude, each one once, and brings back what came of it. The
 * server offers a call again after every reconnect until it has the result, and then gets the one from before.
 */
export class ToolCallControl {
  /** Told what the user does in the Code tab. */
  readonly requests: OpenRequests;
  /** What the user has to decide. */
  readonly approvals: Approvals;
  /** Where the user lets Claude Code's own check decide instead. */
  readonly autoMode = new AutoMode();
  readonly #options: ToolCallControlOptions;

  /** What runs in this window, and what the user allowed. */
  get commands(): Commands {
    return this.#commands;
  }

  readonly #seen = new SeenFiles();
  readonly #commands: Commands;
  /** Oldest first. */
  readonly #undelivered = new Map<string, Handled>();
  /** Those of them that wait their turn, oldest first. */
  readonly #waiting = new Map<string, { readonly handled: Handled; readonly call: ToolCallEvent }>();
  /** Oldest first. */
  readonly #delivered = new Set<string>();
  #running = 0;
  /** Requests with a result that have no answer yet, also of calls that were withdrawn since. */
  #sending = 0;
  #server: string | null = null;
  /**
   * With a damaged record, nothing says what was being done when VS Code last closed: then the calls of the first hello
   * that change or run something are answered as interrupted, and never carried out (D-12).
   */
  #unsure: 'untilHello' | ReadonlySet<string> | null;

  constructor(options: ToolCallControlOptions) {
    this.#options = options;
    this.#unsure = options.handledCalls.wasDamaged ? 'untilHello' : null;
    this.approvals = new Approvals(options.onChange);
    this.#commands = new Commands({
      onChange: () => {
        options.onChange();
      },
    });
    this.requests = new OpenRequests(options.openRequests, (id) => {
      this.approvals.withdraw(id);
      // A command that runs for a conversation nobody waits for any more ends at once, whatever the server says.
      for (const handled of this.#undelivered.values()) if (handled.sessionId === id) handled.work.abort();
    });
  }

  /** Call after every change of the connection. What one server asked for never goes to another. */
  useServer(address: string | null): void {
    // Without one for now, as when the key is wrong, Claude may still be waiting on the server from before.
    if (address !== null) this.requests.useServer(address);
    if (address === this.#server) return;
    this.#server = address;
    void this.close();
  }

  onEvent(event: ServerEvent): void {
    this.requests.onEvent(event);
    switch (event.type) {
      case 'hello': {
        const unanswered = new Set(event.unansweredCallIds);
        for (const id of [...this.#undelivered.keys(), ...this.#delivered]) if (!unanswered.has(id)) this.#forget(id, true);
        // Results from before VS Code started again that nobody waits for any more leave the disk.
        const { handledCalls } = this.#options;
        const server = this.#server ?? '';
        for (const { id } of handledCalls.open(server)) if (!unanswered.has(id)) void handledCalls.over(server, id);
        if (this.#unsure === 'untilHello') this.#unsure = unanswered;
        break;
      }
      case 'tool_call':
        this.#onCall(event);
        break;
      case 'tool_cancel':
        this.#forget(event.callId, true);
        break;
      case 'session_deleted':
        this.autoMode.turn(event.sessionId, false);
        // Stopping is always safe, so whoever deleted it, its apps end.
        void this.#commands.endConversation(event.sessionId);
        break;
      default:
        break;
    }
  }

  /** The user disconnected, here or in another window: nothing goes on for the server that was left. */
  leave(): void {
    this.requests.clear();
    void this.close();
  }

  /** Stops whatever is being done, every command and app included, and forgets what the user allowed. Settles once all has ended. */
  close(): Promise<void> {
    this.autoMode.clear();
    for (const id of [...this.#undelivered.keys(), ...this.#delivered]) this.#forget(id);
    return this.#commands.stopAll();
  }

  /** The same, as VS Code closes. Nothing starts afterwards. */
  dispose(): Promise<void> {
    this.autoMode.clear();
    for (const id of [...this.#undelivered.keys(), ...this.#delivered]) this.#forget(id);
    return this.#commands.close();
  }

  #onCall(call: ToolCallEvent): void {
    if (this.#sending >= MOST_UNDELIVERED) return;
    const { sessionId, callId } = call;
    const known = this.#undelivered.get(callId);
    if (known?.outcome) {
      known.retryWait = FIRST_RETRY_MS;
      void this.#deliver(known, known.outcome);
    }
    if (known || this.#delivered.has(callId) || this.#undelivered.size >= MOST_UNDELIVERED) return;
    const { handledCalls } = this.#options;
    const server = this.#server ?? '';
    const recorded = handledCalls.find(server, callId);
    if (recorded?.isOver === true) return;
    const handled: Handled = {
      server,
      sessionId,
      callId,
      stop: new AbortController(),
      work: new AbortController(),
      outcome: null,
      attempt: 0,
      retry: undefined,
      retryWait: FIRST_RETRY_MS,
    };
    this.#undelivered.set(callId, handled);
    const isUnsure = this.#unsure instanceof Set && this.#unsure.has(callId) && isToolName(call.tool) && !TOOLS[call.tool].onlyReads;
    const kept = recorded?.result && this.#asItIsNow(recorded, recorded.result, call);
    const instead = kept ?? (recorded ? cutOffAs(recorded, call) : isUnsure ? LOST_NOTE : null);
    if (instead) void this.#answerInstead(handled, call, instead);
    else if (!this.requests.has(sessionId)) void this.#deliver(handled, NOT_ASKED);
    else if (this.#waiting.size >= MOST_WAITING) void this.#deliver(handled, TOO_MANY);
    else {
      this.#waiting.set(callId, { handled, call });
      this.#startNext();
    }
  }

  /**
   * A result from before: the same, unless it says that an app runs which has ended since. A call that is known only from
   * the record was left behind by a restart of VS Code or a change of server, and both stop every app.
   */
  #asItIsNow({ tool }: HandledCall, result: ToolOutcome, { sessionId, args }: ToolCallEvent): ToolOutcome {
    if (tool !== 'start_app' || result.isError) return result;
    const command = typeof args === 'object' && args !== null && 'command' in args && typeof args.command === 'string' ? args.command : null;
    if (command !== null && this.#commands.runningApp(sessionId, command)) return result;
    return {
      text: 'The app started, but VS Code closed, or SidePiper left the server, before this result reached you. That stopped it, so it doesn\'t run now. Ask the user whether to start it again.',
      isError: false,
    };
  }

  #startNext(): void {
    const [next] = this.#waiting.values();
    if (!next || this.#running >= MOST_AT_ONCE) return;
    this.#waiting.delete(next.call.callId);
    this.#running += 1;
    void this.#carryOut(next.handled, next.call).finally(() => {
      this.#running -= 1;
      this.#startNext();
    });
  }

  async #carryOut(handled: Handled, call: ToolCallEvent): Promise<void> {
    const outcome = await this.#run(handled.server, call, AbortSignal.any([handled.stop.signal, handled.work.signal])).catch((error: unknown) => {
      this.#options.onFault?.(faultOf(call.tool, error));
      return FAILED;
    });
    // Without a result, a call that was begun counts as interrupted the next time it is offered.
    if (handled.stop.signal.aborted) return;
    await this.#options.handledCalls.end(handled.server, call.callId, outcome);
    // Not waited for, because the next call can start meanwhile.
    void this.#deliver(handled, outcome);
  }

  /** Noted first, so that the call gets the same answer if it is offered again after another start of VS Code. */
  async #answerInstead(handled: Handled, { sessionId, callId, tool }: ToolCallEvent, outcome: ToolOutcome): Promise<void> {
    const { handledCalls } = this.#options;
    await handledCalls.begin({ id: callId, server: handled.server, conversation: sessionId, tool }).catch(() => undefined);
    await handledCalls.end(handled.server, callId, outcome);
    if (!handled.stop.signal.aborted) void this.#deliver(handled, outcome);
  }

  async #run(server: string, call: ToolCallEvent, signal: AbortSignal): Promise<ToolOutcome> {
    // The user may have stopped Claude while the call waited its turn.
    if (!this.requests.has(call.sessionId)) return NOT_ASKED;
    const { folder: folderNow, hasUnsavedChanges, askBeforeEveryChange, changes, onChange } = this.#options;
    const folder = folderNow();
    if (folder.status !== 'ready') return { text: NOT_READY[folder.status], isError: true };
    const tools = await WorkspaceTools.open(folder.path, {
      hasUnsavedChanges,
      askBeforeEveryChange,
      changes,
      seen: this.#seen,
      commands: this.#commands,
      approve: (question, stop) => (this.#isChecked(call) ? Promise.resolve(true) : this.#withoutPlace(() => this.approvals.ask(question, stop))),
      onAct: () => this.#options.handledCalls.begin({ id: call.callId, server, conversation: call.sessionId, tool: call.tool }),
      onMade: (outcome) => this.#options.handledCalls.end(server, call.callId, outcome),
      whyNot: () => {
        if (!this.requests.has(call.sessionId)) return NOT_ASKED.text;
        const now = folderNow();
        if (now.status !== 'ready') return NOT_READY[now.status];
        return now.path === folder.path ? null : 'The user has opened another folder in VS Code since, so nothing was changed. Ask the user which project they mean.';
      },
    });
    const outcome = await tools.run(call, signal);
    if (outcome.outcome) onChange();
    return outcome;
  }

  /**
   * Whether Claude Code's own check stands in for the user's yes. The server alone can't decide that, because it may have
   * been taken over, and the user's choice alone doesn't mean that the check was on when Claude started. Asked for each
   * question, so that turning it off counts at once.
   */
  #isChecked({ sessionId, checked }: ToolCallEvent): boolean {
    return checked === true && this.autoMode.isOn(sessionId);
  }

  /**
   * Waiting for the user takes no place, or a few open questions would stop all reading. Once the user has decided, the
   * call goes on at once, even if that is one more than run at the same time otherwise.
   */
  async #withoutPlace<Result>(wait: () => Promise<Result>): Promise<Result> {
    this.#running -= 1;
    this.#startNext();
    try {
      return await wait();
    } finally {
      this.#running += 1;
    }
  }

  /**
   * Tries for as long as Claude waits. Without the result, Claude would wait for ever. A result that would always be
   * refused is replaced by a short error.
   */
  async #deliver(handled: Handled, outcome: ToolOutcome): Promise<void> {
    clearTimeout(handled.retry);
    handled.outcome = outcome;
    const attempt = ++handled.attempt;
    const { project, request } = this.#options;
    const { sessionId, callId, stop } = handled;
    // Asked once more as the result leaves the computer, because the user may have stopped Claude since. What only read
    // something then goes no further. What changed or ran something was noted first, and Claude is told what came of it.
    const wasDone = this.#options.handledCalls.find(handled.server, callId) !== undefined;
    const { text, isError, outcome: became, interrupted, missingProgram } = this.requests.has(sessionId) || wasDone ? outcome : NOT_ASKED;
    this.#sending += 1;
    try {
      await request({
        method: 'POST',
        path: `/v1/tool-results?project=${project}`,
        body: { sessionId, callId, text, isError, outcome: became, interrupted, missingProgram },
        answer: z.object({}),
      });
    } catch (error) {
      // Refused, because nobody waits for it any more.
      const isOver = error instanceof RefusedError && error.status === 404;
      if (!isOver) {
        if (attempt === handled.attempt && !stop.signal.aborted) this.#onUndelivered(handled, outcome, error);
        return;
      }
    } finally {
      this.#sending -= 1;
    }
    void this.#options.handledCalls.over(handled.server, callId);
    if (!stop.signal.aborted) this.#remember(callId);
  }

  #onUndelivered(handled: Handled, outcome: ToolOutcome, error: unknown): void {
    if (isRefusedForGood(error)) {
      // A server from before Task 13 refuses a result that names a missing program. Claude's text says it all the same.
      if (outcome.missingProgram !== undefined) {
        void this.#deliver(handled, { ...outcome, missingProgram: undefined });
        return;
      }
      if (outcome !== NOT_ACCEPTED) {
        void this.#deliver(handled, NOT_ACCEPTED);
        return;
      }
      if (error instanceof RefusedError) {
        // SidePiper itself takes nothing for this call. If it offers the call again later, everything starts anew.
        this.#forget(handled.callId);
        return;
      }
    }
    handled.retry = setTimeout(() => void this.#deliver(handled, outcome), handled.retryWait);
    handled.retryWait = Math.min(handled.retryWait * 2, LONGEST_RETRY_MS);
  }

  /** The server has the result. The call stays known, because the server may have offered it once more just before. */
  #remember(id: string): void {
    this.#forget(id);
    this.#delivered.add(id);
    const [oldest] = this.#delivered;
    if (oldest !== undefined && this.#delivered.size > MOST_DELIVERED) this.#delivered.delete(oldest);
  }

  /** Over: the server no longer waits for it, so its result leaves the disk. Otherwise it may still offer it again. */
  #forget(id: string, isOver = false): void {
    const handled = this.#undelivered.get(id);
    if (isOver) void this.#options.handledCalls.over(handled?.server ?? this.#server ?? '', id);
    this.#undelivered.delete(id);
    this.#waiting.delete(id);
    this.#delivered.delete(id);
    handled?.stop.abort();
    clearTimeout(handled?.retry);
  }
}
