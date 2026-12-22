import { realpath } from 'node:fs/promises';
import {
  CheckUrlSchema,
  DEFAULT_COMMAND_SECONDS,
  MAX_COMMAND_SECONDS,
  DeleteFileSchema,
  EditFileSchema,
  isToolName,
  ListFilesSchema,
  ReadAppOutputSchema,
  ReadFileSchema,
  RunCommandSchema,
  SearchTextSchema,
  StartAppSchema,
  StopAppSchema,
  WriteFileSchema,
  type MissingProgram,
  type StepOutcome,
  type ToolCallEvent,
} from '@sidepiper/protocol';
import * as z from 'zod';
import { CantStart } from '../commands/processTree';
import type { App } from '../commands/app';
import { loadPage, MAX_PAGE_TEXT, NoPage, statusOf, type Page } from '../commands/checkUrl';
import { TOO_MANY_APPS, type CommandResult, type Commands } from '../commands/commands';
import { MAX_OUTPUT, type OutputText } from '../commands/output';
import { whyNotShown } from '../commands/shownExactly';
import { INSTALLS } from '../text/installs';
import { fit, withNotes } from './answer';
import { canMakeSomethingRun } from './alwaysAsk';
import type { Changes } from './changes';
import { countLines, type LineCounts } from './countLines';
import { listFiles } from './listFiles';
import { isSame, isSamePlan, planDelete, planEdit, planWrite, type Plan, type PlanOptions } from './planChange';
import { hashOf } from './projectFiles';
import { cantChange, Refusal, resolvePath, type ProjectPath } from './projectPath';
import { readFile } from './readFile';
import { searchText, Stopped } from './searchText';
import type { SeenFiles } from './seenFiles';

/** A change that Claude wants to make, for the user to decide about. SidePiper worked out all of it, so Claude's own words aren't in it. */
export interface FileQuestion {
  readonly conversation: string;
  /** The file's real place, relative to the project, with "/" between folders. */
  readonly path: string;
  readonly kind: 'create' | 'change' | 'delete';
  /** The file can make something run, or the user wants to be asked before every change. */
  readonly why: 'delete' | 'runs' | 'setting';
  readonly lines: LineCounts;
  /** Exactly what the file holds, and what it will hold. Null for no file. */
  readonly before: Uint8Array | null;
  readonly after: Uint8Array | null;
}

/**
 * A command that Claude wants to run. The command is the only text of Claude's that the user sees, and it is exactly
 * what runs.
 */
export type CommandQuestion =
  | { readonly conversation: string; readonly kind: 'run'; readonly command: string; /** When SidePiper stops it. */ readonly seconds: number }
  | { readonly conversation: string; readonly kind: 'start'; readonly command: string };

export type Question = FileQuestion | CommandQuestion;

/** Yes, no, or yes to the same command for the rest of the conversation, which only a command can have. */
export type Decision = boolean | 'forConversation';

/** The signal is aborted when the question no longer matters. Then the answer doesn't either. */
export type Approve = (question: Question, signal: AbortSignal | undefined) => Promise<Decision>;

export interface WorkspaceToolsOptions {
  /** Whether VS Code holds changes to this file, given by its real path, that the user hasn't saved. */
  readonly hasUnsavedChanges?: (file: string) => boolean;
  /** Makes the changes and keeps the originals. */
  readonly changes: Changes;
  /** What Claude has read so far. */
  readonly seen: SeenFiles;
  readonly approve: Approve;
  /** The commands of this window, and what the user allowed for a conversation. */
  readonly commands: Commands;
  /** Whether the user wants to be asked before every change, not only the risky ones. */
  readonly askBeforeEveryChange?: () => boolean;
  /** Why nothing may be changed at this moment, for Claude. Null if it may. Asked just before each change. */
  readonly whyNot?: () => string | null;
  /**
   * Called once the call is about to change or run something, after every question and check. Throws a Refusal if it
   * can't be noted, and then nothing is done.
   */
  readonly onAct?: () => Promise<void>;
  /**
   * Called once a change is made, with what Claude will be told, while no other change can be made. If it is noted then,
   * the change is never made again for the same call, also when the record of originals lets go of the file.
   */
  readonly onMade?: (outcome: ToolOutcome) => Promise<void>;
}

/** What Claude is told. An error is something Claude should know went wrong, worded so that it knows what to do. */
export interface ToolOutcome {
  readonly text: string;
  readonly isError: boolean;
  /** What became of the file, for the step in the conversation. */
  readonly outcome?: StepOutcome | undefined;
  /** Carried out or not, nobody knows what came of it, because VS Code ended meanwhile. */
  readonly interrupted?: true | undefined;
  /** The command failed because this program isn't installed, for the step in the conversation. */
  readonly missingProgram?: MissingProgram | undefined;
}

/** A call as it came from the server: the tool may be unknown, and the arguments are whatever Claude sent. */
export type ToolCall = Pick<ToolCallEvent, 'sessionId' | 'callId' | 'tool' | 'args'>;

/**
 * Carries out Claude's tools in the project folder on this computer. Every call comes from the network, so this is what
 * keeps Claude inside the folder and away from files that usually hold passwords. Doesn't use VS Code, so it can be
 * tested alone.
 */
export class WorkspaceTools {
  readonly #root: string;
  readonly #hasUnsavedChanges: (file: string) => boolean;
  readonly #changes: Changes;
  readonly #seen: SeenFiles;
  readonly #approve: Approve;
  readonly #commands: Commands;
  readonly #askBeforeEveryChange: () => boolean;
  readonly #whyNot: () => string | null;
  readonly #onAct: () => Promise<void>;
  readonly #onMade: (outcome: ToolOutcome) => Promise<void>;

  private constructor(root: string, options: WorkspaceToolsOptions) {
    this.#root = root;
    this.#hasUnsavedChanges = options.hasUnsavedChanges ?? (() => false);
    this.#changes = options.changes;
    this.#seen = options.seen;
    this.#approve = options.approve;
    this.#commands = options.commands;
    this.#askBeforeEveryChange = options.askBeforeEveryChange ?? (() => false);
    this.#whyNot = options.whyNot ?? (() => null);
    this.#onAct = options.onAct ?? (() => Promise.resolve());
    this.#onMade = options.onMade ?? (() => Promise.resolve());
  }

  /** Uses the folder's real name, so that every path is compared with what the system gives back. */
  static async open(folder: string, options: WorkspaceToolsOptions): Promise<WorkspaceTools> {
    return new WorkspaceTools(await realpath(folder), options);
  }

  /** The signal is aborted when the user stops Claude. A stopped call ends at once, and its answer goes nowhere. */
  async run(call: ToolCall, signal?: AbortSignal): Promise<ToolOutcome> {
    try {
      if (signal?.aborted === true) throw new Stopped();
      const answer = await this.#answer(call, signal);
      return typeof answer === 'string' ? { text: fit(answer), isError: false } : { ...answer, text: fit(answer.text) };
    } catch (error) {
      if (error instanceof Refusal) return { text: fit(error.message), isError: true };
      throw error;
    }
  }

  async #answer(call: ToolCall, signal: AbortSignal | undefined): Promise<string | ToolOutcome> {
    const { sessionId, tool, args } = call;
    if (!isToolName(tool)) {
      throw new Refusal(`SidePiper on the user's computer doesn't have a tool called "${tool}". The user may need to update the SidePiper extension in VS Code.`);
    }
    switch (tool) {
      case 'read_file': {
        const { path, start_line: startLine = 1, line_count: lineCount } = parse(tool, ReadFileSchema, args);
        const file = await resolvePath(this.#root, path);
        const isUndone = this.#changes.isUndone(sessionId, this.#inProject(file));
        const { text, seen } = await readFile({ file, startLine, lineCount, isUnsaved: this.#hasUnsavedChanges(file.absolute), isUndone });
        this.#changes.toldUndone(sessionId, this.#inProject(file));
        this.#seen.read(sessionId, this.#inProject(file), seen);
        return text;
      }
      case 'list_files': {
        const { path = '.' } = parse(tool, ListFilesSchema, args);
        return listFiles(await resolvePath(this.#root, path));
      }
      case 'search_text': {
        const { text, path = '.' } = parse(tool, SearchTextSchema, args);
        return searchText({ folder: await resolvePath(this.#root, path), text, signal });
      }
      case 'write_file': {
        const wanted = parse(tool, WriteFileSchema, args);
        return this.#change(call, (options) => planWrite(wanted, options), signal);
      }
      case 'edit_file': {
        const wanted = parse(tool, EditFileSchema, args);
        return this.#change(call, (options) => planEdit(wanted, options), signal);
      }
      case 'delete_file': {
        const wanted = parse(tool, DeleteFileSchema, args);
        return this.#change(call, (options) => planDelete(wanted, options), signal);
      }
      case 'run_command': {
        const { command, timeout_seconds: seconds = DEFAULT_COMMAND_SECONDS } = parse(tool, RunCommandSchema, args);
        return this.#runCommand(call, command, seconds, signal);
      }
      case 'start_app':
        return this.#startApp(call, parse(tool, StartAppSchema, args).command, signal);
      case 'read_app_output': {
        const app = this.#app(call, parse(tool, ReadAppOutputSchema, args).app_id);
        await app.refreshAddress();
        return describeApp(app);
      }
      case 'stop_app': {
        const app = this.#app(call, parse(tool, StopAppSchema, args).app_id);
        if (!app.isRunning && app.status !== 'stopping') return `${app.id} had already ended.`;
        await this.#onAct();
        await app.stop();
        return `Stopped ${app.id}, with everything it started.`;
      }
      case 'check_url':
        return this.#checkUrl(call, parse(tool, CheckUrlSchema, args).url, signal);
    }
  }

  /**
   * Makes the change that "plan" works out. It is worked out again for every check, because the project can change at any
   * moment, above all while the user decides.
   */
  async #change({ sessionId, callId }: ToolCall, plan: (options: PlanOptions) => Promise<Plan>, signal: AbortSignal | undefined): Promise<ToolOutcome> {
    // VS Code may have closed after the change, but before the server had the answer.
    const made = this.#changes.madeBy(sessionId, callId);
    if (made !== null) return { text: `This was already done: the file was ${made}.`, isError: false, outcome: made };
    const planNow = () =>
      plan({
        root: this.#root,
        hasUnsavedChanges: this.#hasUnsavedChanges,
        refuseIfUndone: (file) => {
          if (!this.#changes.isUndone(sessionId, this.#inProject(file))) return;
          this.#changes.toldUndone(sessionId, this.#inProject(file));
          throw new Refusal(`The user undid your changes to ${file.relative}, so this change wasn't made. Read the file again, if it is there. Don't bring back what was undone unless the user asks for it, but do go on with what the user asks for now.`);
        },
        knowledge: (file, { bytes }) => this.#seen.knowledge(sessionId, this.#inProject(file), hashOf(bytes)),
      });

    const shown = await planNow();
    const { file } = shown;
    const old = shown.before?.bytes ?? null;
    if (isSame(old, shown.after)) return { text: `${file.relative} already holds exactly this, so nothing was changed.`, isError: false };
    const why = this.#whyAsk(shown);
    if (why !== null) {
      const kind = old === null ? 'create' : shown.after === null ? 'delete' : 'change';
      const question: FileQuestion = { conversation: sessionId, path: file.relative, kind, why, lines: countLines(old, shown.after), before: old, after: shown.after };
      const decision = await this.#approve(question, signal);
      if (signal?.aborted === true) throw new Stopped();
      if (decision === false) return DECLINED;
    }

    /** Whatever the user said yes to, and nothing else. Without a question, a change by another conversation meanwhile is no harm. */
    const refuseIfOther = (expected: Plan, now: Plan) => {
      if (isSamePlan(expected, now)) return;
      throw new Refusal(`${file.relative} has just been changed by the user or another program, so nothing was changed. Read it again, and then decide whether your change still makes sense.`);
    };
    const refuseIfNotNow = (now: Plan) => {
      if (signal?.aborted === true) throw new Stopped();
      const whyNot = this.#whyNot();
      if (whyNot !== null) throw new Refusal(whyNot);
      if (why === null && this.#whyAsk(now) !== null) throw new Refusal('The user has just chosen to be asked before every change, so nothing was changed. Try it once more.');
    };
    return this.#changes.exclusively(async () => {
      const agreed = await planNow();
      refuseIfNotNow(agreed);
      if (why !== null) refuseIfOther(shown, agreed);
      const { before, after, newFolders, isKnown, places } = agreed;
      const where = places > 1 ? ` in ${String(places)} places` : '';
      const result: ToolOutcome =
        before === null
          ? { text: `Created ${agreed.file.relative}.`, isError: false, outcome: 'created' }
          : after === null
            ? { text: `Deleted ${agreed.file.relative}.`, isError: false, outcome: 'deleted' }
            : { text: `Changed ${agreed.file.relative}${where}.`, isError: false, outcome: 'changed' };
      await this.#onAct();
      try {
        await this.#changes.make({
          ...this.#inProject(agreed.file),
          conversation: sessionId,
          call: callId,
          before,
          after,
          newFolders,
          check: async () => {
            refuseIfOther(agreed, await planNow());
            refuseIfNotNow(agreed);
          },
          onMade: () => this.#onMade(result),
        });
      } catch (error) {
        throw cantChange(agreed.file.relative, error);
      }
      if (after && isKnown) this.#seen.knows(sessionId, this.#inProject(agreed.file), hashOf(after));
      return result;
    });
  }

  /** Runs the command only after a yes for exactly this text, and checks everything again just before it starts. */
  async #runCommand({ sessionId }: ToolCall, command: string, seconds: number, signal: AbortSignal | undefined): Promise<ToolOutcome> {
    if (!(await this.#mayRun({ conversation: sessionId, kind: 'run', command, seconds }, signal))) return COMMAND_DECLINED;
    await this.#onAct();
    const result = await refusingIfCantStart(this.#commands.run({ conversation: sessionId, command, folder: this.#root, seconds }, signal));
    return describeResult(result, seconds, signal?.aborted === true);
  }

  /** The same command again in the same conversation is the app that already runs. */
  async #startApp({ sessionId }: ToolCall, command: string, signal: AbortSignal | undefined): Promise<ToolOutcome> {
    this.#refuseIfNotShown(command);
    const same = this.#commands.runningApp(sessionId, command);
    if (same) return { text: alreadyRuns(same), isError: false };
    if (!this.#commands.canStartApp()) throw new Refusal(TOO_MANY_APPS);
    if (!(await this.#mayRun({ conversation: sessionId, kind: 'start', command }, signal))) return COMMAND_DECLINED;
    await this.#onAct();
    return describeStart(await refusingIfCantStart(this.#commands.startApp({ conversation: sessionId, command, folder: this.#root }, signal)));
  }

  /** Only an app of this conversation, at exactly the address its program listens on now, and nothing of the user's goes with it. */
  async #checkUrl({ sessionId }: ToolCall, url: string, signal: AbortSignal | undefined): Promise<ToolOutcome> {
    const address = URL.parse(url);
    const isLocal = address?.hostname === 'localhost' || address?.hostname === '127.0.0.1';
    if (address?.protocol !== 'http:' || !isLocal || address.username !== '' || address.password !== '') throw new Refusal(ONLY_LOCAL);
    const port = Number(address.port === '' ? 80 : address.port);
    const listening = await this.#commands.listenerFor(sessionId, port, address.hostname === '127.0.0.1');
    if (listening === null) {
      const where = address.hostname === '127.0.0.1' ? `127.0.0.1 port ${String(port)}` : `port ${String(port)}`;
      throw new Refusal(`No app that start_app started in this conversation listens on ${where} now. Use read_app_output to see an app's address, or start it with start_app.`);
    }
    try {
      const page = await loadPage({ listening, path: `${address.pathname}${address.search}`, hostHeader: address.host, waitMs: this.#commands.pageWaitMs, signal });
      // The app may have ended meanwhile, or another program taken the port with a narrower address, and answered instead.
      const after = await this.#commands.listenerFor(sessionId, port, address.hostname === '127.0.0.1');
      if (after?.pid !== listening.pid || after.host !== listening.host) {
        throw new Refusal(
          `The app stopped listening on port ${String(port)} while the page loaded, so SidePiper didn't pass on what came back: another program may have answered. Use read_app_output to see whether the app still runs.`,
        );
      }
      return describePage(page);
    } catch (error) {
      if (signal?.aborted === true) throw new Stopped();
      if (error instanceof NoPage) throw new Refusal(error.message);
      throw error;
    }
  }

  #app({ sessionId }: ToolCall, id: string): App {
    const app = this.#commands.findApp(sessionId, id);
    if (app) return app;
    throw new Refusal(
      `There is no app called ${JSON.stringify(id)} in this conversation. start_app gives each app an ID such as app-1, and only the conversation that started an app can use it.`,
    );
  }

  /**
   * Whether the user allows exactly this command, now or earlier in this conversation. Everything is checked again
   * after the answer, just before it starts.
   */
  async #mayRun(question: CommandQuestion, signal: AbortSignal | undefined): Promise<boolean> {
    const { conversation, kind, command } = question;
    this.#refuseIfNotShown(command);
    this.#refuseIfNotNow(signal);
    if (!this.#commands.isAllowed(conversation, kind, command)) {
      const decision = await this.#approve(question, signal);
      if (signal?.aborted === true) throw new Stopped();
      if (decision === false) return false;
      if (decision === 'forConversation') this.#commands.allow(conversation, kind, command);
    }
    this.#refuseIfNotNow(signal);
    return true;
  }

  #refuseIfNotShown(command: string): void {
    const notShown = whyNotShown(command);
    if (notShown !== null) throw new Refusal(notShown);
  }

  /** Throws if the user stopped Claude, no longer waits for it, or opened another folder. */
  #refuseIfNotNow(signal: AbortSignal | undefined): void {
    if (signal?.aborted === true) throw new Stopped();
    const whyNot = this.#whyNot();
    if (whyNot !== null) throw new Refusal(whyNot);
  }

  #whyAsk({ file, after }: Plan): FileQuestion['why'] | null {
    if (after === null) return 'delete';
    if (canMakeSomethingRun(file.relative)) return 'runs';
    return this.#askBeforeEveryChange() ? 'setting' : null;
  }

  #inProject({ relative: path }: ProjectPath): { root: string; path: string } {
    return { root: this.#root, path };
  }
}


const DECLINED: ToolOutcome = {
  text: "The user said no to this, so nothing was changed. That is final: don't try it again, and don't do the same in another way. Ask the user what they would prefer.",
  isError: true,
  outcome: 'declined',
};

const COMMAND_DECLINED: ToolOutcome = {
  text: "The user said no to this, so it didn't run. That is final: don't try it again, and don't do the same in another way. Ask the user what they would prefer.",
  isError: true,
  outcome: 'declined',
};

const ONLY_LOCAL =
  "check_url only loads pages from apps that start_app started, at http://localhost or http://127.0.0.1 with the app's port, such as http://localhost:5173/. It can't load other addresses.";

/** Any answer of the page means the check worked, also "not found": its status tells Claude how the page did. */
function describePage({ status, type, location, text, isCut }: Page): ToolOutcome {
  const heading = `${statusOf(status)}${type === '' ? '' : `, ${type}`}`;
  if (location !== null && status >= 300 && status < 400) {
    return {
      text: `${statusOf(status)}. It leads to ${location}, which SidePiper didn't follow. To check that page too, call check_url with it, if it belongs to an app that start_app started.`,
      isError: false,
    };
  }
  if (text === null) return { text: `${heading}. It isn't text, so it isn't shown.`, isError: false };
  if (text === '') return { text: `${heading}. The page sent nothing.`, isError: false };
  const notes = isCut ? [`(Only the beginning is shown, because the page is longer than ${MAX_PAGE_TEXT.toLocaleString('en')} characters.)`] : [];
  return { text: withNotes(`${heading}. What the page sent, as text. Pictures, styles and scripts that it loads were not loaded:\n\n${text}`, notes), isError: false };
}

async function refusingIfCantStart<T>(starting: Promise<T>): Promise<T> {
  try {
    return await starting;
  } catch (error) {
    if (error instanceof CantStart) throw new Refusal(error.message);
    throw error;
  }
}

/** What a program printed, for Claude, with a note if its beginning had to be left out. */
function printed(heading: string, { text, isCut }: OutputText): { text: string; notes: string[] } {
  if (text === '') return { text: '', notes: [] };
  const notes = isCut ? [`(The beginning of what it printed was left out, because it was longer than ${MAX_OUTPUT.toLocaleString('en')} characters.)`] : [];
  return { text: `\n\n${heading}\n${text}`, notes };
}

function addressOf(app: App): string {
  return app.address === null ? '' : ` It listens at ${app.address}.`;
}

function alreadyRuns(app: App): string {
  return `${app.id} already runs this command, so it wasn't started again.${addressOf(app)} To start it afresh, stop it first with stop_app.`;
}

/** Right after start_app. */
function describeStart(app: App): ToolOutcome {
  if (app.status === 'ended') {
    const output = printed('What it printed:', app.output.read());
    return { text: withNotes(`${app.id} ended at once, with exit code ${String(app.code)}, so it doesn't run.${output.text}`, output.notes), isError: true };
  }
  const how =
    app.address === null
      ? `Started ${app.id}. It runs, but hasn't opened a port yet. Use read_app_output to see whether it does later. SidePiper can't see a port that Docker or a similar tool opens.`
      : `Started ${app.id}. It listens at ${app.address} and keeps running until you stop it with stop_app, or the user stops it. To see whether a page works, use check_url.`;
  const output = printed('What it printed so far:', app.output.read());
  return { text: withNotes(`${how}${output.text === '' ? ' It hasn\'t printed anything yet.' : output.text}`, output.notes), isError: false };
}

/** For read_app_output. */
function describeApp(app: App): string {
  const state = {
    starting: app.address === null ? `${app.id} is starting.` : `${app.id} runs and listens at ${app.address}.`,
    running: app.address === null ? `${app.id} runs, but hasn't opened a port.` : `${app.id} runs and listens at ${app.address}.`,
    stopping: `${app.id} is being stopped.`,
    stopped: `${app.id} was stopped.`,
    ended: `${app.id} ended by itself, with exit code ${String(app.code)}.`,
  }[app.status];
  const output = printed('What it printed lately:', app.output.read());
  return withNotes(`${state}${output.text === '' ? ' It hasn\'t printed anything.' : output.text}`, output.notes);
}

/** How a command ended, and the end of what it printed, for Claude. Never in the history or a log. */
function describeResult({ code, timedOut, leftRunning, output, missingProgram }: CommandResult, seconds: number, isStopped: boolean): ToolOutcome {
  if (missingProgram !== null) {
    const install = INSTALLS[missingProgram];
    // Otherwise Claude tries one way around it after another, such as a download, which can't help.
    const text =
      `${missingProgram} isn't installed on the user's computer. The command couldn't run, and nothing else that needs it can. ` +
      `Tell the user to install ${install}, then to ask you to try again. Don't try other ways around it, such as another command or a download.`;
    const shown = printed('What it printed:', output);
    return { text: withNotes(`${text}${shown.text}`, shown.notes), isError: true, missingProgram };
  }
  const ended = timedOut
    ? `SidePiper stopped it after ${String(seconds)} seconds, because it hadn't finished. If it needs longer, ask for more with timeout_seconds, up to ${String(MAX_COMMAND_SECONDS)}. If it keeps running by design, use start_app instead.`
    : code === null && isStopped
      ? "The user stopped this while it ran, so SidePiper ended it, with everything it started. It may have done part of its work. Don't run it again unless the user asks for it."
      : code === null
      ? 'SidePiper stopped it, because VS Code closed or the user left the server. Ask the user whether to run it again.'
      : code === 0
        ? 'It finished with exit code 0.'
        : `It ended with exit code ${String(code)}, which usually means that it failed.`;
  const left = leftRunning ? ' It left programs running, and SidePiper stopped them. For something that should keep running, use start_app.' : '';
  const isError = code !== 0;
  const shown = printed('What it printed:', output);
  return { text: withNotes(`${ended}${left}${shown.text === '' ? ' It printed nothing.' : shown.text}`, shown.notes), isError };
}

/** Claude sees what was wrong, so that it can call again with better arguments. */
function parse<Schema extends z.ZodType>(tool: string, schema: Schema, args: unknown): z.infer<Schema> {
  const parsed = schema.safeParse(args);
  if (!parsed.success) throw new Refusal(`The arguments for ${tool} aren't right:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
