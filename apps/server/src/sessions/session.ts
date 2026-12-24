import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { TOOLS, type Attached, type ErrorItem, type HistoryItem, type PictureAnswer, type ProjectEnvironment, type ProjectId, type ServerEvent, type ToolCallEvent, type ToolName } from '@sidepiper/protocol';
import type { ClaudeOutput, ToolUse } from '../claude/claudeOutput';
import { ClaudeProcess, type ClaudeEnding } from '../claude/claudeProcess';
import type { ClaudeProgram } from '../claude/claudeProgram';
import { compareTools, LOAD_SKILL, projectTool, toolServerConfig, type CodeStart } from '../claude/conversationArguments';
import type { Choice } from '../claude/models';
import { READ_SKILL_FILE, readSkillFile } from '../claude/skillFiles';
import { chosenByClaude, keepsCheck, type SkillSet } from '../claude/skillSet';
import { stepEndOf, targetOf, ToolCalls, type ToolOutcome } from '../tools/toolCalls';
import { FORGOTTEN, inPlainWords, LOST_CLAUDE, missingTools, NO_AUTO_MODE, RESTARTED, STOPPED, tooManySteps, tooManyStepsCall, UNREADABLE, unexpectedTools } from './problems';
import type { IdleClaudes } from './idleClaudes';
import type { Message, MessageFile } from './message';
import { CLAUDE_TEMPORARY, PICTURES, type PictureSpace } from './pictureSpace';
import { reasonOf } from './sessionFile';
import { SessionRecord, type SessionRecordOptions } from './sessionRecord';

export interface SessionOptions extends SessionRecordOptions {
  readonly program: ClaudeProgram;
  /** Where Claude reaches the tool server, such as "http://127.0.0.1:8765". */
  readonly toolAddress: () => string;
  /** Shared by every conversation on the server. */
  readonly idleClaudes: IdleClaudes;
  readonly pictures: PictureSpace;
  /** Calls of tools in one request. */
  readonly maxSteps: number;
}

/** A call as Claude made it, after the server checked it. */
export interface NewCall {
  /** The number Claude gave the call. */
  readonly requestId: string | number;
  readonly tool: ToolName;
  readonly args: Readonly<Record<string, unknown>>;
}

/** An idle Claude needs about 100 MB. */
const IDLE_LIMIT_MS = 10 * 60 * 1000;

/** Claude normally stops within half a second. */
const STOP_LIMIT_MS = 5_000;

/** What Claude is working on: from the user's message until the reply ended, one way or another. */
interface Request {
  readonly message: Message;
  /** Claude has reported for work. Before that, nothing it says is about this request. */
  isReady: boolean;
  /** Claude was started as if it knew the conversation, and as if it didn't. */
  hasTriedBoth: boolean;
  /** Told once it has ended. The user asked to stop it if somebody is waiting here. */
  readonly waiting: (() => void)[];
  /** Claude uses an API key, rather than a sign-in. Known once it is ready. */
  usesKey: boolean;
  /** Claude Code's mark on Anthropic's last answer, if that was a failure. */
  mark: string | undefined;
  /** When a plan's usage limit resets, if Claude Code said that it was reached. */
  resetsAt: number | undefined;
  /** Calls of tools so far. */
  steps: number;
  /** Why SidePiper stopped it, if the user didn't. */
  halted: ErrorItem | undefined;
  /** The tools Claude wanted to use so far, by Claude's own IDs. Only in Auto mode, where one can be stopped before it gets here. */
  readonly uses: Map<string, ToolUse>;
  /** Those of them that were stopped and have a step already. */
  readonly blocked: Set<string>;
  /** A skill may have let Claude use tools without the check of Auto mode (D-128). */
  mayBeUnchecked: boolean;
}

/** What Claude Code says when it was started the wrong way, in either direction. */
const WRONG_START = /No conversation found with session ID|Session ID \S+ is already in use/;

/** The step for a skill that Claude chose. Not the name of a tool, because Claude Code has that one. */
const USE_SKILL = 'use_skill';

/** For Claude, which normally no longer waits for it. */
const STOPPED_CALL: ToolOutcome = { text: 'The user stopped this before it was done.', isError: true };

/** One conversation, and the Claude that takes part in it. */
export class Session {
  readonly project: ProjectId;
  readonly record: SessionRecord;
  readonly #program: ClaudeProgram;
  readonly #folder: string;
  readonly #toolAddress: () => string;
  readonly #publish: (event: ServerEvent) => void;
  readonly #env: ProjectEnvironment | undefined;
  readonly #calls = new ToolCalls();
  /** The token that opens the tool server, for the Claude it was made for. Hashed, so that comparing takes the same time. */
  #toolAccess: { readonly claude: ClaudeProcess; readonly tokenHash: Buffer } | null = null;
  /** The one that takes part. Null if none does, or if it is being ended. */
  #claude: ClaudeProcess | null = null;
  /** The one that was started last. It may still be ending. */
  #latest: ClaudeProcess | null = null;
  #request: Request | null = null;
  /** Claude was started, or is about to be, so that Claude Code checks what it does (D-127). Changes only between requests. */
  #isAutoMode = false;
  /** The skills that Claude was started with, or is about to be. Undefined in a chat, and where the server knows none. */
  #skills: SkillSet | undefined;
  #idleTimer: NodeJS.Timeout | undefined;
  readonly #idleClaudes: IdleClaudes;
  readonly #pictures: PictureSpace;
  readonly #maxSteps: number;

  constructor(options: SessionOptions) {
    this.project = options.saved.project;
    this.record = new SessionRecord(options);
    this.#program = options.program;
    this.#idleClaudes = options.idleClaudes;
    this.#pictures = options.pictures;
    this.#maxSteps = options.maxSteps;
    this.#folder = options.folder;
    this.#toolAddress = options.toolAddress;
    this.#publish = options.publish;
    this.#env = options.saved.env;
    // The server stopped in the middle of a reply, and Claude stopped with it.
    if (this.isWorking) this.record.endRequest('failed', RESTARTED);
  }

  get isWorking(): boolean {
    return this.record.summary.status === 'working';
  }

  /**
   * A choice counts from this message on, and Auto mode only for this one. Claude Code takes either only when it starts, and
   * its skills too, so the one that waits has to go.
   */
  send(message: Message, changes: Partial<Choice> = {}, isAutoMode = false, skills?: SkillSet): void {
    this.#stopWaiting();
    const before = this.record.choice;
    const choice = { ...before, ...changes };
    if (choice.model !== before.model || choice.effort !== before.effort || isAutoMode !== this.#isAutoMode || skills !== this.#skills) this.#dismiss();
    this.#isAutoMode = isAutoMode;
    this.#skills = skills;
    const request: Request = { message, isReady: false, hasTriedBoth: false, waiting: [], usesKey: false, mark: undefined, resetsAt: undefined, steps: 0, halted: undefined, uses: new Map(), blocked: new Set(), mayBeUnchecked: message.skill !== undefined && !keepsCheck(message.skill) };
    this.#request = request;
    this.record.beginRequest(message.text, this.#keep(message.files), choice);
    if (this.#claude) this.#claude.send(message, this.record.lostText);
    else void this.#start(request);
  }

  /** Only the token of the Claude that takes part now opens the tool server. */
  acceptsToken(token: string): boolean {
    const access = this.#toolAccess;
    if (access?.claude !== this.#claude) return false;
    return timingSafeEqual(hash(token), access.tokenHash);
  }

  /** Oldest first, as the events that asked for them, each with when it was made among all calls on this server. */
  get waitingCalls(): { made: number; event: ToolCallEvent }[] {
    const sessionId = this.record.summary.id;
    return this.#calls.waiting.map(({ made, callId, tool, args }) => ({ made, event: { type: 'tool_call', sessionId, callId, tool, args, ...this.#checked(tool) } }));
  }

  /** Goes to the user's computer as an event, and waits however long it takes. The step in the history says what it is about. */
  callTool({ requestId, tool, args }: NewCall, answer: (outcome: ToolOutcome) => void): void {
    const refusal = this.#countStep();
    if (refusal) {
      answer(refusal);
      this.#haltAtLimit();
      return;
    }
    const callId = randomUUID();
    const step = this.record.addStep(tool, targetOf(args));
    this.#calls.add({ callId, requestId, tool, args, step, answer });
    this.#publish({ type: 'tool_call', sessionId: this.record.summary.id, callId, tool, args, ...this.#checked(tool) });
  }

  /** Whether Claude has skills, and so their files. */
  get hasSkills(): boolean {
    return this.#skills !== undefined;
  }

  /** Answered here, because the files of a skill are on the server. Nothing but a step in the history reaches the user's computer. */
  async readSkillFile(path: string, answer: (outcome: ToolOutcome) => void): Promise<void> {
    const refusal = this.#countStep();
    if (refusal) {
      answer(refusal);
      this.#haltAtLimit();
      return;
    }
    const request = this.#request;
    const { target, ...outcome } = await readSkillFile(path, this.#skills?.folders ?? [], join(this.#folder, CLAUDE_TEMPORARY));
    // The user may have deleted the conversation, or stopped the reply and written again, meanwhile.
    if (request && this.#request === request) this.record.endStep(this.record.addStep(READ_SKILL_FILE, targetOf({ path: target })), stepEndOf(outcome));
    answer(outcome);
  }

  /** Returns what to tell Claude instead, if it can't do anything more. */
  #countStep(): ToolOutcome | undefined {
    const request = this.#request;
    // Claude made this call before it learned that the user stopped the reply.
    if (!request || request.waiting.length > 0) return STOPPED_CALL;
    // A misled Claude can call tools without end, and each call adds to the history.
    if (request.steps >= this.#maxSteps) return tooManyStepsCall(this.#maxSteps);
    request.steps += 1;
    return undefined;
  }

  /** After Claude was told, so that it still knows why when the user says "go on". */
  #haltAtLimit(): void {
    const request = this.#request;
    if (!request || request.waiting.length > 0 || request.steps < this.#maxSteps) return;
    request.halted = tooManySteps(this.#maxSteps);
    void this.stop();
  }

  /**
   * In Auto mode, no call that changes or runs something gets here without Claude Code's check, unless a skill let it
   * through. The others are allowed beforehand.
   */
  #checked(tool: ToolName): Pick<ToolCallEvent, 'checked'> {
    return this.#isAutoMode && !TOOLS[tool].onlyReads && this.#request?.mayBeUnchecked !== true ? { checked: true } : {};
  }

  /** False if no such call waits, and then nothing has changed. */
  answerCall(callId: string, outcome: ToolOutcome): boolean {
    const call = this.#calls.take(callId);
    if (!call) return false;
    this.record.endStep(call.step, stepEndOf(outcome));
    call.answer(outcome);
    return true;
  }

  /** Claude no longer waits for the call it gave this number. Changes nothing if it has ended already. */
  cancelCall(requestId: string | number): void {
    const call = this.#calls.waiting.find((waiting) => waiting.requestId === requestId);
    if (call) this.#stopCall(call.callId);
  }

  /** Undefined if this conversation has no such picture, or it can't be read. */
  async picture(id: string): Promise<PictureAnswer | undefined> {
    // Only an ID from the history becomes part of a path.
    const attached = this.record.findPicture(id);
    if (!attached) return undefined;
    try {
      return { type: attached.type, data: (await readFile(join(this.#folder, PICTURES, attached.id))).toString('base64') };
    } catch {
      return undefined;
    }
  }

  /** Settles once the reply has ended, which may be a moment before it was stopped. */
  async stop(): Promise<void> {
    const request = this.#request;
    if (!request) return;
    const ended = new Promise<void>((resolve) => request.waiting.push(resolve));
    if (request.isReady) this.#claude?.interrupt();
    const tooSlow = setTimeout(() => {
      if (this.#request !== request) return;
      this.#kill();
      this.#endStopped();
    }, STOP_LIMIT_MS);
    await ended;
    clearTimeout(tooSlow);
  }

  async close(): Promise<void> {
    const gone = this.#abandon();
    this.record.close();
    await gone;
  }

  /** Throws if that isn't possible, and then nothing has changed. Otherwise only the files are left, and nobody sees them. */
  delete(): { cleanUp: () => Promise<void> } {
    this.record.delete();
    const gone = this.#abandon();
    return {
      cleanUp: async () => {
        // Windows keeps a folder in which a program runs.
        await gone;
        await this.#removeFolder();
        // What couldn't be deleted still takes room.
        this.#pictures.measure(this.#folder);
      },
    };
  }

  /**
   * Pictures are kept, so that they can be shown again. A text file is only listed with its name and size: the user still
   * has it, and Claude's own copy of the conversation holds it.
   */
  #keep(files: readonly MessageFile[]): Attached[] {
    const kept = files.map((file): Attached => {
      if (file.kind === 'text') return { kind: 'text', name: file.name, size: Buffer.byteLength(file.text) };
      const id = randomUUID();
      try {
        mkdirSync(join(this.#folder, PICTURES), { recursive: true, mode: 0o700 });
        writeFileSync(join(this.#folder, PICTURES, id), file.bytes, { mode: 0o600, flush: true });
      } catch (error) {
        // Claude still gets it. Only showing it again fails, and then the panel shows its name instead.
        console.error(
          `Couldn't keep a picture of conversation ${this.record.summary.id} (${reasonOf(error)}). Check that the disk has space and that this user owns that folder.`,
        );
      }
      return { kind: 'picture', id, name: file.name, type: file.type, size: file.bytes.length };
    });
    const sent = files.reduce((bytes, file) => bytes + (file.kind === 'picture' ? file.bytes.length : 0), 0);
    // Claude Code copies each picture it gets. It is counted again from the disk once the reply has ended.
    if (sent > 0) this.#pictures.measure(this.#folder, sent);
    return kept;
  }

  /** The user's computer is told, because it may still be working on the call or waiting to be asked again. */
  #stopCall(callId: string): void {
    const call = this.#calls.take(callId);
    if (!call) return;
    this.record.endStep(call.step, { status: 'stopped' });
    this.#publish({ type: 'tool_cancel', sessionId: this.record.summary.id, callId });
    call.answer(STOPPED_CALL);
  }

  /** With the reply over, nobody waits for these any more. */
  #stopCalls(): void {
    for (const { callId } of this.#calls.waiting) this.#stopCall(callId);
  }

  /** Nothing that Claude is still doing counts any more. Settles when it has ended. */
  async #abandon(): Promise<void> {
    this.#stopWaiting();
    this.#claude = null;
    this.#finishRequest();
    this.#latest?.kill();
    await this.#latest?.gone;
  }

  async #removeFolder(): Promise<void> {
    try {
      await rm(this.#folder, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      console.error(`Couldn't delete all files of a deleted conversation (${reasonOf(error)}). Delete ${this.#folder} by hand.`);
    }
  }

  async #start(request: Request): Promise<void> {
    // Two of them at once would both write to the same conversation.
    await this.#latest?.gone;
    if (this.#request !== request) return;

    const claude = this.#startClaude();
    if (!claude) return;
    this.#claude = claude;
    this.#latest = claude;
    void claude.gone.then((ending) => {
      if (claude === this.#claude) this.#onGone(ending);
    });
    claude.send(request.message, this.record.lostText);
  }

  #startClaude(): ClaudeProcess | undefined {
    // Empty, because Claude treats the folder it starts in as the user's work.
    const cwd = join(this.#folder, 'scratch');
    const temporary = join(this.#folder, CLAUDE_TEMPORARY);
    const { id } = this.record.summary;
    try {
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      mkdirSync(temporary, { recursive: true, mode: 0o700 });
      const tools = this.#prepareTools();
      const start = { id, ...this.record.choice, isKnown: this.record.knownToClaude !== 'no', ...(tools && { code: tools.code }) };
      const claude = new ClaudeProcess(this.#program, start, { cwd, temporary }, (output) => {
        // One that was ended can still have something to say.
        if (claude === this.#claude) this.#onOutput(output);
      });
      if (tools) {
        this.#toolAccess = { claude, tokenHash: hash(tools.token) };
        void claude.gone.then(() => rm(tools.code.configFile, { force: true }));
      }
      return claude;
    } catch (error) {
      this.#onLost('notStarted', reasonOf(error));
      return undefined;
    }
  }

  /**
   * In Code mode, a new token for each start of Claude, in a file only the owner can read. Each file has its own name,
   * because the one of the Claude before is removed only once that one has gone.
   */
  #prepareTools(): { code: CodeStart; token: string } | undefined {
    const env = this.#env;
    if (this.record.summary.mode !== 'code' || !env) return undefined;
    const token = randomBytes(32).toString('base64url');
    const configFile = join(this.#folder, `tools-${randomUUID()}.json`);
    const config = toolServerConfig(`${this.#toolAddress()}/mcp/${this.record.summary.id}`, token);
    writeFileSync(configFile, JSON.stringify(config), { mode: 0o600, flush: true });
    return { code: { configFile, env, isAutoMode: this.#isAutoMode, skills: this.#skills }, token };
  }

  /** It ended without being asked to. With nothing to do that doesn't matter: the next message starts another one. */
  #onGone({ how, reason, lastWords }: ClaudeEnding): void {
    this.#stopWaiting();
    this.#claude = null;
    const request = this.#request;
    if (!request) return;
    if (request.hasTriedBoth || !WRONG_START.test(lastWords)) {
      this.#onLost(how, reason);
      return;
    }
    request.hasTriedBoth = true;
    const known = this.record.knownToClaude;
    // A conversation that Claude only likely had may never have been saved, and then nothing was forgotten.
    if (known === 'surely') this.record.addNote(FORGOTTEN);
    this.record.knownToClaude = known === 'no' ? 'surely' : 'no';
    void this.#start(request);
  }

  /** The conversation is on disk, so the next message can start a new one that knows it all. */
  #dismiss(): void {
    this.#stopWaiting();
    this.#claude?.finish();
    this.#claude = null;
  }

  #finishRequest(): void {
    for (const tell of this.#request?.waiting ?? []) tell();
    this.#request = null;
  }

  #end(how: 'completed' | 'stopped' | 'failed', lastItem?: HistoryItem): void {
    this.#stopCalls();
    this.#pictures.measure(this.#folder);
    this.record.endRequest(how, lastItem);
    this.#finishRequest();
    if (!this.#claude) return;
    this.#idleTimer = setTimeout(() => {
      this.#dismiss();
    }, IDLE_LIMIT_MS).unref();
    this.#idleClaudes.add(this, () => {
      this.#dismiss();
    });
  }

  /** Its Claude no longer waits for a message: one came, or the Claude is gone. */
  #stopWaiting(): void {
    clearTimeout(this.#idleTimer);
    this.#idleClaudes.remove(this);
  }

  /** By the user, or by SidePiper, which then says why. */
  #endStopped(): void {
    const halted = this.#request?.halted;
    if (halted) this.#end('failed', halted);
    else this.#end('stopped', { kind: 'note', text: STOPPED });
  }

  #fail(problem: ErrorItem): void {
    this.#kill();
    this.#end('failed', problem);
  }

  #onLost(how: ClaudeEnding['how'], reason: string): void {
    // Without its own last words, because they can quote the conversation.
    console.warn(`Claude was lost during a reply in conversation ${this.record.summary.id} (${reason}). Check that "claude" works on this computer.`);
    if (this.#request?.waiting.length) this.#endStopped();
    else this.#fail(LOST_CLAUDE[how]);
  }

  #kill(): void {
    this.#claude?.kill();
    this.#claude = null;
  }

  /** The user should see what was stopped, and Claude can't go on for ever with something that is stopped each time. */
  #onBlocked(request: Request, { useId, tool, isByCheck }: Extract<ClaudeOutput, { type: 'blocked' }>): void {
    if (!projectTool(tool) || !this.#isAutoMode) return;
    // Claude Code can say that Auto mode is on, and then refuse every call because this model doesn't have it.
    if (!isByCheck) {
      this.#fail(NO_AUTO_MODE);
      return;
    }
    const use = request.uses.get(useId);
    if (use && !this.#showBlocked(request, use)) this.#haltAtLimit();
  }

  /** Once for each, because the end of a request lists all of them again. False if it is one step too many. */
  #showBlocked(request: Request, { id, name, args }: ToolUse): boolean {
    const tool = projectTool(name);
    if (!tool || request.blocked.has(id)) return true;
    request.blocked.add(id);
    if (this.#countStep()) return false;
    this.record.endStep(this.record.addStep(tool, targetOf(args)), { status: 'failed', blocked: true });
    return true;
  }

  /** Claude chose a skill by itself. Any other one was refused, or can't be known. */
  #onSkill(request: Request, { args }: ToolUse): void {
    const skill = this.#skills && chosenByClaude(this.#skills, String(args.skill));
    if (!skill || !keepsCheck(skill)) request.mayBeUnchecked = true;
    if (!skill) return;
    if (this.#countStep()) this.#haltAtLimit();
    else this.record.endStep(this.record.addStep(USE_SKILL, skill.name), { status: 'done' });
  }

  #onOutput(output: ClaudeOutput): void {
    const request = this.#request;
    if (!request) return;
    switch (output.type) {
      case 'ready': {
        request.isReady = true;
        request.usesKey = output.usesKey;
        const { missing, unexpected } = compareTools(this.record.summary.mode, this.hasSkills, output.tools);
        if (unexpected.length > 0) this.#fail(unexpectedTools(unexpected));
        else if (missing.length > 0) {
          console.warn(
            `Claude started without SidePiper's tools (${missing.join(', ')}) in conversation ${this.record.summary.id}. Check that programs on this computer can reach ${this.#toolAddress()}, and that Claude Code isn't too new for this version of SidePiper.`,
          );
          this.#fail(missingTools(missing));
        } else if (this.#isAutoMode && !output.isAutoMode) this.#fail(NO_AUTO_MODE);
        else if (request.waiting.length > 0) this.#claude?.interrupt();
        break;
      }
      case 'begin':
        this.record.beginText();
        break;
      case 'piece':
        this.record.addPiece(output.text);
        break;
      case 'answer':
        if (output.text !== undefined) this.record.addReply(output.text);
        for (const use of output.uses) {
          if (use.name === LOAD_SKILL) this.#onSkill(request, use);
          else if (this.#isAutoMode) request.uses.set(use.id, use);
        }
        break;
      case 'blocked':
        this.#onBlocked(request, output);
        break;
      case 'end':
        if (!request.isReady) {
          // It couldn't start, and ends now. What it says then tells why.
          this.#claude?.finish();
          break;
        }
        if (!output.isError) {
          this.record.knownToClaude = 'surely';
          // There is nothing left to stop, so those over the limit of steps are only left out.
          if (this.#isAutoMode) for (const use of output.blocked) this.#showBlocked(request, use);
          if (request.halted) this.#endStopped();
          else this.#end('completed');
          break;
        }
        if (this.record.knownToClaude === 'no') this.record.knownToClaude = 'likely';
        if (request.waiting.length > 0) this.#endStopped();
        else {
          const { mark, usesKey, resetsAt } = request;
          const { text: said, reason } = output;
          this.#end('failed', inPlainWords({ said, mark, reason, usesKey, resetsAt, model: this.record.summary.model }));
        }
        break;
      case 'failure':
        request.mark = output.mark;
        break;
      case 'limit':
        request.resetsAt = output.resetsAt;
        break;
      case 'retry':
        this.record.retrying({ attempt: output.attempt, of: output.of });
        break;
      case 'unreadable':
        this.#fail(UNREADABLE);
        break;
    }
  }
}

function hash(text: string): Buffer {
  return createHash('sha256').update(text).digest();
}
