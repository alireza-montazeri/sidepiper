import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isAlive, type Mark } from './alive.ts';
import { describePicture } from './describePicture.ts';
import type { Asked, Failure, Received, Scenario, Step, ToolCall } from './scenario';
import { commandsOf, type Command } from './skills.ts';
import { connectToolServers, RefusedMessage, type ToolResult, type ToolServer } from './toolServers.ts';

/** Long enough for any test. It only makes sure that a failed test leaves nothing running. */
const LONGEST_HOLD_MS = 60_000;

const HELLO: readonly Step[] = [{ write: 'Hello ' }, { write: 'from ' }, { write: 'Claude.' }];

/** One part of a message, as Claude Code takes it in "stream-json". */
type Part = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

/** What Claude Code 2.1.351 said when Anthropic refused a picture. It had removed the picture by then. */
const PICTURE_REFUSED = 'API Error: An image in the conversation could not be processed. The image may be damaged or in a format that is not supported.';

/** What Claude Code tells Claude when somebody stops a reply. */
const INTERRUPTED = '[Request interrupted by user]';

/** What Claude Code tells Claude about a call that was open when somebody stopped the reply. */
const INTERRUPTED_CALL = '[Request interrupted by user for tool use]';

/** What Claude Code 2.1.351 told Claude, when resumed, about each call that was open when its process ended. */
const CUT_OFF_CALL =
  "[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. Check whether it took effect before relying on it or running it again.]";

/** The start of what Claude Code told Claude on 24 December 2026 about a call that its check stopped. */
const STOPPED_BY_CHECK = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [No rule named] No rule or reason came with this block.';

/** How many times Claude Code 2.1.351 tried again before it gave up, and how long it waited before the first. */
const MAX_RETRIES = 10;
const FIRST_RETRY_DELAY_MS = 500;
const LONGEST_RETRY_DELAY_MS = 32_000;

/** What Claude Code 2.1.351 says, and marks, at the end of a request that failed. */
interface FailureLines {
  /** The tries before it gives up, each with the status Anthropic answered and Claude Code's mark for it. */
  readonly retries?: { readonly status: number; readonly error: string };
  readonly text: string;
  readonly mark: string | null;
  readonly status: number | null;
  readonly type?: string;
  readonly apiError?: string;
  /** Why the request ended. "api_error" unless there is another. */
  readonly reason?: string | null;
}

/**
 * As seen against a stand-in for Anthropic's service on 22 December 2026, apart from the two that need a real sign-in or
 * plan. Their words are copied from the program's own text, and their marks are those of the same kind of failure.
 */
const FAILURES: Readonly<Record<Failure, FailureLines>> = {
  notSignedIn: { text: 'Not logged in · Please run /login', mark: 'authentication_failed', status: null, apiError: 'no_credential' },
  // Copied, not seen.
  signInEnded: { text: 'Login expired · Please run /login', mark: 'authentication_failed', status: 401, type: 'authentication_error' },
  keyRefused: {
    retries: { status: 401, error: 'authentication_failed' },
    text: 'Invalid API key · Fix external API key',
    mark: 'authentication_failed',
    status: 401,
    type: 'authentication_error',
  },
  noCredit: { text: 'Credit balance is too low', mark: 'billing_error', status: 400, type: 'invalid_request_error' },
  // Copied, not seen: with an API key, Claude Code reports no usage limit, and tries again as for rateLimit.
  usageLimit: { text: "You've hit your session limit · resets 3pm", mark: 'rate_limit', status: 429, type: 'rate_limit_error' },
  rateLimit: {
    retries: { status: 429, error: 'rate_limit' },
    text: "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.",
    mark: 'rate_limit',
    status: 429,
    type: 'rate_limit_error',
  },
  // The stand-in's address followed, because Claude Code was told to use it instead of Anthropic's.
  busy: {
    retries: { status: 529, error: 'overloaded' },
    text: 'API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.',
    mark: 'server_error',
    status: 529,
    type: 'overloaded_error',
  },
  tooLong: {
    text: 'Prompt is too long · the request is ~210000 tokens (limit 200000) but this conversation is only ~292 tokens — the rest is system prompt, tool definitions, and attachment content. A single-exchange conversation cannot be compacted; reduce attached files/tools or start with less context.',
    mark: 'invalid_request',
    status: 400,
    type: 'invalid_request_error',
    reason: 'prompt_too_long',
  },
  cutOff: {
    text: "API Error: Claude's response exceeded the 128000 output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.",
    mark: 'max_output_tokens',
    status: null,
    apiError: 'max_output_tokens',
  },
};

/** What Claude Code tells Claude, as if the user said it, each time a reply was cut at its length limit. */
const GO_ON_AFTER_CUT =
  'Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.';

/** Claude Code carried on by itself this many times before it gave up. */
const CUT_OFF_ROUNDS = 3;

/** How Claude Code named the key it was given, in the line that says it is ready. A subscription has none. */
const KEY_SOURCES: Readonly<Record<Scenario['signIn'], string>> = {
  none: 'none',
  subscription: 'none',
  apiKey: 'ANTHROPIC_API_KEY',
  apiKeyHelper: 'apiKeyHelper',
  cloudProvider: 'none',
  somethingNew: 'none',
};

/** A call that waits for its tool server. */
interface OpenCall {
  readonly server: ToolServer;
  readonly controller: AbortController;
  requestId?: number;
}

/**
 * Holds a conversation the way Claude Code 2.1.351 does with "--input-format stream-json". What it prints and what it
 * still knows afterwards copy what the real program was seen to do on 18 December 2026, when Anthropic was a stand-in.
 * Fields that say nothing about a conversation, such as costs, are left out.
 */
export async function holdConversation(folder: string, mark: Mark, given: readonly string[]): Promise<void> {
  const valueOf = (option: string): string | undefined => (given.includes(option) ? given[given.indexOf(option) + 1] : undefined);
  const id = valueOf('--resume') ?? valueOf('--session-id') ?? randomUUID();
  const memoryFile = join(folder, 'memory', `${id}.json`);
  const isKnown = existsSync(memoryFile);
  if (given.includes('--resume') && !isKnown) {
    const problem = `No conversation found with session ID: ${id}`;
    print({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, errors: [problem], startup_failure_reason: 'resume_target_not_found' });
    console.error(problem);
    process.exitCode = 1;
    return;
  }
  if (!given.includes('--resume') && isKnown) {
    console.error(`Error: Session ID ${id} is already in use.`);
    process.exitCode = 1;
    return;
  }

  // Claude Code connects to its tool servers as soon as it starts, before any message.
  const toolServers = connectToolServers(valueOf('--mcp-config'));
  let nextToolUse = 1;
  const openCalls = new Set<OpenCall>();

  // The real program doesn't notice a second one, and both would write to the same conversation.
  // Each adds itself before it looks, so that of two that start together at least one finds the other.
  const startsFile = join(folder, 'running', id);
  appendFileSync(startsFile, `${mark}\n`);
  for (const other of readFileSync(startsFile, 'utf8').split('\n')) {
    if (other !== '' && other !== mark && (await isAlive(folder, other))) throw new Error('Two Claudes for one conversation.');
  }

  const known = isKnown ? (JSON.parse(readFileSync(memoryFile, 'utf8')) as string[]) : [];
  // Seen on 22 December 2026, both after the server stopped properly and after it was ended at once.
  const cutOff = known.length - known.findLastIndex((entry) => !entry.startsWith('call: ')) - 1;
  for (let index = 0; index < cutOff; index++) known.push(`tool: ${CUT_OFF_CALL}`);
  // A reply that was cut off with its process is gone. Claude Code puts this in its place.
  if (/^(user|tool): /.test(known.at(-1) ?? '')) known.push('assistant: No response requested.');
  const remember = (entry: string) => {
    known.push(entry);
    // In one go, because the server may end this process at any moment. Claude Code only adds lines to its file, so an
    // end halfway doesn't cost it the conversation either.
    writeFileSync(`${memoryFile}.new`, JSON.stringify(known));
    renameSync(`${memoryFile}.new`, memoryFile);
  };

  const commands = commandsOf(given);
  /** The skill that this message started. Its "allowed-tools" count until the reply ends. */
  let skill: Command | undefined;
  /** Calls that weren't allowed, which Claude Code lists again at the end of the reply. */
  let denials: object[] = [];
  /** What a skill with "context: fork" does. Claude Code prints that only once the skill is done. */
  let later: object[] | null = null;
  let interrupted = false;
  let isWorking = false;
  /** The real program usually notices an interrupt before this too, but it was seen to miss one. */
  let isReady = false;
  let isInputOver = false;
  let queue = Promise.resolve();

  readInput(
    (line) => {
      const input = JSON.parse(line) as { type: string; request_id?: string; message: { content: Part[] }; request?: { subtype: string } };
      if (input.type === 'user') {
        queue = queue.then(() => answer(input.message.content));
      } else if (input.request?.subtype === 'initialize') {
        const account = { email: 'owner@fake-account.example', organization: "Fake Owner's Organisation" };
        const listed = commands.map((command) => ({ ...command, skill: undefined }));
        if (readScenario(folder).knowsNoSkillList === true) print({ type: 'control_response', response: { subtype: 'error', request_id: input.request_id, error: 'Unknown request' } });
        else print({ type: 'control_response', response: { subtype: 'success', request_id: input.request_id, response: { commands: listed, agents: [], account, pid: process.pid } } });
      } else if (readScenario(folder).ignoresInterrupts !== true) {
        print({ type: 'control_response', response: { subtype: 'success', request_id: input.request_id, response: { still_queued: [] } } });
        interrupted = isReady;
        // Claude Code tells each tool server about each open call, then stops waiting for it.
        if (interrupted) for (const open of openCalls) cancel(open);
      }
    },
    () => {
      isInputOver = true;
      if (!isWorking) end();
    },
  );

  async function answer(parts: readonly Part[]): Promise<void> {
    isWorking = true;
    interrupted = false;
    const scenario = readScenario(folder);
    const texts = parts.flatMap((part) => (part.type === 'text' ? [part.text] : []));
    const hasPicture = parts.some(({ type }) => type === 'image');
    const isPictureRefused = scenario.refusesPictures === true && hasPicture;
    for (const part of parts) if (part.type === 'image') keepCopy(part.source.data);
    const message = parts.flatMap((part) => {
      if (part.type === 'text') return [withFiles(scenario, part.text)];
      return isPictureRefused ? [] : [describePicture(part.source.media_type, Buffer.from(part.source.data, 'base64'))];
    });
    if (scenario.start === 'crashesAfterSaving') {
      remember(`user: ${message.join('\n')}`);
      process.exit(1);
    }
    if (scenario.start === 'slow') await hold();

    const builtIn = valueOf('--tools')?.split(',') ?? [];
    const tools = scenario.tools ?? [...builtIn, ...(await toolServers).flatMap((server) => server.tools)];
    isReady = true;
    const apiKeySource = scenario.keySourceIsNull === true ? null : KEY_SOURCES[scenario.signIn];
    print({ type: 'system', subtype: 'init', session_id: id, apiKeySource, tools, mcp_servers: [], model: valueOf('--model'), permissionMode: modeOf(scenario), slash_commands: [], skills: [] });
    print({ type: 'system', subtype: 'status', status: 'requesting', session_id: id });
    // With a picture, the real program took "/clear" for a command again. Which part it looks at isn't known, so here any does.
    const command = (hasPicture ? texts : texts.slice(-1)).map(commandIn).find((found) => found !== undefined);
    skill = command?.skill && !given.includes('--disable-slash-commands') ? command : undefined;
    denials = [];
    later = skill?.skill?.isForked === true ? [] : null;
    if (command && !skill) runCommand(`/${command.name}`);
    else if (skill && isSwitchedOff(skill)) {
      print({ type: 'result', subtype: 'success', is_error: false, result: `Skill "${skill.name}" is disabled via skillOverrides.`, session_id: id });
    } else {
      // Claude gets the text of the skill in place of its name.
      if (skill) message.push(`[skill ${skill.name}] ${(message.pop() ?? '').replace(/^\S+\s*/, '')}`);
      await reply(isPictureRefused ? { ...scenario, reply: [{ error: PICTURE_REFUSED }] } : ownReply(scenario, texts.at(-1) ?? ''), message.join('\n'));
    }

    isWorking = false;
    isReady = false;
    if (isInputOver) end();
  }

  /** Claude Code looks for a command only at the very start of a text. */
  function commandIn(text: string): Command | undefined {
    const name = /^\/(\S+)/.exec(text)?.[1];
    return name === undefined ? undefined : commands.find((command) => command.name === name || command.aliases?.includes(name) === true);
  }

  function isSwitchedOff({ name }: Command, by: readonly string[] = ['off']): boolean {
    const settings = JSON.parse(valueOf('--settings') ?? '{}') as { skillOverrides?: Record<string, string> };
    return by.includes(settings.skillOverrides?.[name] ?? 'on');
  }

  /** The server puts the user's own text last, after any files. */
  function ownReply(scenario: Scenario, text: string): Scenario {
    const steps = Object.entries(scenario.replies ?? {}).find(([message]) => message === text.trim())?.[1];
    return steps ? { ...scenario, reply: steps } : scenario;
  }

  /** Claude Code keeps a copy of every picture in a temporary folder. The fake's own folder stands in for the system's. */
  function keepCopy(data: string): void {
    const temporary = process.env.CLAUDE_CODE_TMPDIR ?? join(folder, 'tmp');
    mkdirSync(join(temporary, 'claude-images'), { recursive: true });
    writeFileSync(join(temporary, 'claude-images', randomUUID()), Buffer.from(data, 'base64'));
  }

  function end(): void {
    setTimeout(() => process.exit(0), readScenario(folder).endsSlowly === true ? 300 : 0);
  }

  async function reply({ reply: replySteps = HELLO, savesLate = false, refusedModels = [] }: Scenario, message: string): Promise<void> {
    const model = valueOf('--model') ?? '';
    // What Claude Code 2.1.351 printed for a model that the account can't use.
    const steps = refusedModels.includes(model)
      ? [{ error: `There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run --model to pick a different model.` }]
      : replySteps;
    let isSaved = false;
    /** Claude Code saves the message only when the reply starts. Ended before that, it doesn't know the conversation. */
    const save = () => {
      if (isSaved) return;
      isSaved = true;
      remember(`user: ${message}`);
      appendFileSync(join(folder, 'asked.jsonl'), `${JSON.stringify({ model: valueOf('--model') ?? '', effort: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? valueOf('--effort') ?? null, known } satisfies Asked)}\n`);
    };

    let text = '';
    const write = (piece: string) => {
      if (text === '') {
        printStream({ type: 'message_start', message: { type: 'message', role: 'assistant', content: [] } });
        printStream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      }
      text += piece;
      printStream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
    };
    const finishText = (details = {}) => {
      if (text === '') return;
      printAssistant([{ type: 'text', text }], details);
      printStream({ type: 'content_block_stop', index: 0 });
      remember(`assistant: ${text}`);
      text = '';
    };

    let retries = 0;
    /** Anthropic didn't answer as it should, so Claude Code waits a little, and asks again from the start. */
    const retry = ({ status, error }: { readonly status: number; readonly error: string }) => {
      if (text !== '') {
        printStream({ type: 'content_block_stop', index: 0 });
        printStream({ type: 'message_stop' });
      }
      text = '';
      retries += 1;
      const delay = Math.min(FIRST_RETRY_DELAY_MS * 2 ** (retries - 1), LONGEST_RETRY_DELAY_MS);
      print({ type: 'system', subtype: 'api_retry', attempt: retries, max_retries: MAX_RETRIES, retry_delay_ms: delay, error_status: status, error, session_id: id });
    };

    /** Claude Code gives up. Its words also come as a reply of Claude's, but marked as an error, and the end is "success". */
    const fail = ({ text: said, mark, status, type, apiError, reason = 'api_error' }: FailureLines) => {
      save();
      const api = { api_error_status: status, ...(type !== undefined && { api_error_type: type }), ...(apiError !== undefined && { api_error: apiError }) };
      printAssistant([{ type: 'text', text: said }], { error: mark, is_api_error_message: true, ...api });
      print({ type: 'result', subtype: 'success', is_error: true, stop_reason: 'stop_sequence', terminal_reason: reason, result: said, ...api, session_id: id });
    };

    for (const step of steps) {
      if (step === 'hold') await hold();
      if (interrupted) break;
      if (step === 'hold') continue;
      if (!savesLate) save();
      if (step === 'crash') {
        console.error('CRASH OUTPUT: something inside Claude broke');
        // Waits until everything before it has been written, because ending the process could cut that off.
        await new Promise((written) => process.stdout.write('', written));
        process.exit(3);
      } else if (step === 'retry') {
        retry({ status: 529, error: 'overloaded' });
      } else if ('write' in step) {
        write(step.write);
      } else if ('search' in step) {
        finishText();
        search(step.search);
      } else if ('skill' in step) {
        finishText();
        useSkill(step.skill, step.saying);
      } else if ('call' in step || 'calls' in step) {
        finishText();
        const [result] = await callTools('call' in step ? [step.call] : step.calls);
        if ('call' in step && step.whenRefused !== undefined && result?.isError === true && result.text.startsWith('The user said no')) {
          write(step.whenRefused);
          break;
        }
      } else if ('print' in step) {
        process.stdout.write(step.isUnended === true ? step.print : `${step.print}\n`);
      } else if ('error' in step) {
        fail({ text: step.error, mark: step.mark === undefined ? 'unknown' : step.mark, status: null, ...(step.reason !== undefined && { reason: step.reason }) });
        return;
      } else {
        const lines = FAILURES[step.fail];
        if (lines.retries) while (retries < MAX_RETRIES) retry(lines.retries);
        if (step.fail === 'usageLimit') {
          const resetsAt = step.resetsAt ?? Math.floor(Date.now() / 1000) + 3600;
          const info = { status: 'rejected', resetsAt, rateLimitType: 'five_hour', utilization: 1 };
          print({ type: 'rate_limit_event', rate_limit_info: info, uuid: randomUUID(), session_id: id });
        }
        if (step.fail === 'cutOff') {
          // Each time, Claude goes on where it was cut off, and is cut off again.
          for (let round = 0; round <= CUT_OFF_ROUNDS; round++) {
            if (round > 0) {
              print({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: GO_ON_AFTER_CUT }] }, isSynthetic: true, session_id: id });
              remember(`user: ${GO_ON_AFTER_CUT}`);
              print({ type: 'system', subtype: 'status', status: 'requesting', session_id: id });
            }
            write(round === 0 ? 'A very long answer' : ' and on');
            finishText();
            finishMessage('max_tokens');
          }
        }
        fail(lines);
        return;
      }
    }

    save();
    if (interrupted) {
      later = null;
      if (text !== '') {
        finishText({ aborted: true });
        finishMessage(null);
      }
      print({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: INTERRUPTED }] }, parent_tool_use_id: null, session_id: id });
      remember(`user: ${INTERRUPTED}`);
      const errors = ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null'];
      print({ type: 'result', subtype: 'error_during_execution', is_error: true, errors, terminal_reason: 'aborted_streaming', session_id: id });
      return;
    }
    const result = text;
    if (later) {
      // The last words of the skill come once more, as Claude's own.
      const isDoneBy = { parent_tool_use_id: `forked-command-${skill?.name ?? ''}` };
      finishText();
      for (const line of later) print({ ...line, ...isDoneBy });
      later = null;
      printAssistant([{ type: 'text', text: result }]);
    }
    finishText();
    finishMessage('end_turn');
    print({ type: 'result', subtype: 'success', is_error: false, result, permission_denials: denials, terminal_reason: 'completed', session_id: id });
  }

  /** Claude Code hands Claude the text of the skill, if a rule allows it and no setting keeps it for the user. */
  function useSkill(name: string, saying?: string): void {
    const found = commands.find((command) => command.skill && (command.name === name || command.aliases?.includes(name) === true));
    const useId = `toolu_${String(nextToolUse++)}`;
    printAssistant([...(saying === undefined ? [] : [{ type: 'text', text: saying }]), { type: 'tool_use', id: useId, name: 'Skill', input: { skill: name } }]);
    finishMessage('tool_use');
    const isAllowed = valueOf('--allowedTools')?.split(',').includes(`Skill(${name})`) === true;
    const problem = !found
      ? `Unknown skill: ${name}`
      : isSwitchedOff(found, ['off', 'user-invocable-only'])
        ? `Skill ${name} is disabled for model invocation in skillOverrides settings`
        : isAllowed
          ? undefined
          : `Execute skill: ${name}`;
    if (problem === undefined) skill = found;
    print({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: useId, content: problem ?? `Launching skill: ${name}`, is_error: problem !== undefined }] },
      parent_tool_use_id: null,
      session_id: id,
    });
    remember(`tool: ${problem ?? `[skill ${name}]`}`);
  }

  function search(query: string): void {
    printStream({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'WebSearch', input: {} } });
    printStream({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ query }) } });
    printAssistant([{ type: 'tool_use', id: 'toolu_1', name: 'WebSearch', input: { query } }]);
    printStream({ type: 'content_block_stop', index: 1 });
    finishMessage('tool_use');
    const isAllowed = valueOf('--allowedTools')?.split(',').includes('WebSearch') === true;
    const content = isAllowed
      ? `Web search results for query: "${query}"`
      : "Claude requested permissions to use WebSearch, but you haven't granted it yet.";
    print({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content }] }, parent_tool_use_id: null, session_id: id });
    print({ type: 'system', subtype: 'status', status: 'requesting', session_id: id });
    remember(`tool: ${content}`);
  }

  /** As Claude Code does: calls of tools that only read go out together, and every other call waits for those before it. */
  async function callTools(calls: readonly ToolCall[]): Promise<ToolResult[]> {
    const servers = await toolServers;
    const uses = calls.map((call) => ({ ...call, useId: `toolu_${String(nextToolUse++)}` }));
    printAssistant(uses.map(({ tool, args, useId }) => ({ type: 'tool_use', id: useId, name: `mcp__${serverOf(servers, tool)?.name ?? 'unknown'}__${tool}`, input: args })));
    finishMessage('tool_use');
    for (const { tool, args } of uses) remember(`call: ${tool} ${JSON.stringify(args)}`);
    const onlyReads = ({ tool }: ToolCall) => serverOf(servers, tool)?.onlyReads.has(tool) === true;
    const results: ToolResult[] = [];
    for (let next = 0; next < uses.length; next = results.length) {
      const end = uses.findIndex((use, index) => index > next && !(onlyReads(use) && onlyReads(uses[index - 1] ?? use)));
      results.push(...(await Promise.all(uses.slice(next, end === -1 ? undefined : end).map((use) => callTool(servers, use, use.useId)))));
    }
    for (const [index, { tool, args, useId }] of uses.entries()) {
      const result = results[index] ?? { text: '', isError: true };
      print({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: useId, content: result.text, is_error: result.isError }] },
        parent_tool_use_id: null,
        session_id: id,
      });
      remember(`tool: ${result.text}`);
      appendFileSync(join(folder, 'received.jsonl'), `${JSON.stringify({ sessionId: id, tool, args, ...result } satisfies Received)}\n`);
    }
    print({ type: 'system', subtype: 'status', status: 'requesting', session_id: id });
    return results;
  }

  /** What Claude Code 2.1.351 says for a tool it doesn't have, or one it may not use without asking. */
  async function callTool(servers: readonly ToolServer[], { tool, args }: ToolCall, useId: string): Promise<ToolResult> {
    const server = serverOf(servers, tool);
    const name = `mcp__${server?.name ?? 'sidepiper'}__${tool}`;
    if (!server) return { text: `Error: No such tool available: ${name}`, isError: true };
    const allowed = valueOf('--allowedTools')?.split(',') ?? [];
    // Seen on 24 December 2026: what a skill allows isn't checked in Auto mode either.
    const isAllowedBySkill = skill?.skill?.allowedTools.includes(name) === true;
    if (!isAllowedBySkill && !allowed.includes(name) && !allowed.includes(`mcp__${server.name}`)) {
      const scenario = readScenario(folder);
      const isAutoMode = modeOf(scenario) === 'auto' && scenario.noAutoMode === undefined;
      if (!isAutoMode || (scenario.checkStops !== undefined && JSON.stringify(args).includes(scenario.checkStops))) {
        const text = isAutoMode ? STOPPED_BY_CHECK : `Claude requested permissions to use ${name}, but you haven't granted it yet.`;
        denials.push({ tool_name: name, tool_use_id: useId, tool_input: args });
        // Not for a skill that works by itself.
        if (!later) print({ type: 'system', subtype: 'permission_denied', tool_name: name, tool_use_id: useId, ...(isAutoMode && { decision_reason_type: 'classifier' }), message: text, session_id: id });
        return { text, isError: true };
      }
    }
    const open: OpenCall = { server, controller: new AbortController() };
    openCalls.add(open);
    try {
      return await server.call(tool, args, open.controller.signal, (requestId) => {
        open.requestId = requestId;
      });
    } catch (error) {
      if (open.controller.signal.aborted) return { text: INTERRUPTED_CALL, isError: true };
      if (error instanceof RefusedMessage) return { text: `Error calling tool: ${error.message}`, isError: true };
      return { text: 'Error calling tool: the connection to the tool server was lost.', isError: true };
    } finally {
      openCalls.delete(open);
    }
  }

  function modeOf({ noAutoMode }: Scenario): string {
    return valueOf('--permission-mode') === 'auto' && noAutoMode !== 'says' ? 'auto' : 'default';
  }

  function cancel({ server, controller, requestId }: OpenCall): void {
    // Whether the server hears it makes no difference to Claude.
    if (requestId !== undefined) server.cancel(requestId).catch(() => undefined);
    controller.abort();
  }

  function serverOf(servers: readonly ToolServer[], tool: string): ToolServer | undefined {
    return servers.find((server) => server.tools.includes(`mcp__${server.name}__${tool}`));
  }

  /** Without "--disable-slash-commands" the real program carries these out. Wiping the memory stands for all of them. */
  function runCommand(command: string): void {
    if (!given.includes('--disable-slash-commands')) {
      known.length = 0;
      writeFileSync(memoryFile, '[]');
    }
    print({ type: 'result', subtype: 'success', is_error: false, result: `${command} isn't available in this environment.`, session_id: id });
  }

  function withFiles({ brokenFileBlock }: Scenario, text: string): string {
    const isSettingOff = process.env.CLAUDE_CODE_DISABLE_ATTACHMENTS !== '1' || brokenFileBlock === 'setting';
    const settings = JSON.parse(valueOf('--settings') ?? '{}') as { permissions?: { deny?: string[] } };
    const isReadingAllowed = settings.permissions?.deny?.includes('Read') !== true || brokenFileBlock === 'rule';
    if (!isSettingOff || !isReadingAllowed) return text;
    const files = [...text.matchAll(/@"([^"]+)"/g)].map(([, file = '']) => file).filter((file) => existsSync(file));
    return [text, ...files.map((file) => readFileSync(file, 'utf8'))].join('\n');
  }

  async function hold(): Promise<void> {
    const file = join(folder, 'holding', String(process.pid));
    writeFileSync(file, mark);
    const giveUpAt = Date.now() + LONGEST_HOLD_MS;
    while (existsSync(file) && !interrupted) {
      if (Date.now() > giveUpAt) process.exit(3);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  function finishMessage(stopReason: string | null): void {
    printStream({ type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null } });
    printStream({ type: 'message_stop' });
  }

  function printAssistant(content: object[], details = {}): void {
    const line = { type: 'assistant', message: { type: 'message', role: 'assistant', content }, parent_tool_use_id: null, session_id: id, ...details };
    if (later) later.push(line);
    else print(line);
  }

  function printStream(event: object): void {
    if (!later && given.includes('--include-partial-messages')) print({ type: 'stream_event', event, session_id: id, parent_tool_use_id: null });
  }
}

export function readScenario(folder: string): Scenario {
  return JSON.parse(readFileSync(join(folder, 'scenario.json'), 'utf8')) as Scenario;
}

function print(line: object): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

function readInput(onLine: (line: string) => void, onEnd: () => void): void {
  let unfinished = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (text: string) => {
    const lines = (unfinished + text).split('\n');
    unfinished = lines.pop() ?? '';
    for (const line of lines) onLine(line);
  });
  process.stdin.on('end', onEnd);
}
