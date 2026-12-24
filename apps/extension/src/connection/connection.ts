import type { IncomingMessage } from 'node:http';
import { MAX_REQUEST_BYTES, type ClaudeStatus, type ServerEvent } from '@sidepiper/protocol';
import type * as z from 'zod';
import { readJson, requireAccepted } from './answers';
import { ask } from './ask';
import { checkClaude, checkHealth } from './checkHealth';
import { EventReader } from './eventReader';
import { explainFailure } from './explainFailure';
import { readEntered, type Entered, type Login } from './login';
import { NOTHING_OFFERED, type Offer } from './offer';
import { connectionLost, noAnswer, noLiveEvents, ProblemError, serverFault, sshFailed, type Problem } from './problems';
import type { ServerAddress } from './serverAddress';
import { openTunnel, systemSsh, USUAL_SERVER_PORT, type SshProgram, type Tunnel } from './sshTunnel';
import { TimeLimit } from './timeLimit';

/** The server may take 10 seconds to ask Claude about its sign-in before it answers. */
const ANSWER_LIMIT_MS = 15_000;

/** To sign in with SSH, perhaps by way of another server, and to do it again if SidePiper has a port of its own there. */
const SSH_LIMIT_MS = 30_000;

/**
 * The server gives a whole request five minutes to arrive, as Node.js does by default, so the largest takes that long at
 * about 0.7 Mbit/s. Waiting longer than the server would for one of its size gains nothing.
 */
const SLOWEST_UPLOAD_BYTES_PER_MS = MAX_REQUEST_BYTES / 300_000;

/** The server says something every 15 seconds, so this means two keep-alives in a row are missing. */
const SILENCE_LIMIT_MS = 40_000;

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 30_000;

/** Something that accepts a connection and drops it again must not be asked every second for ever. */
const PROVEN_AFTER_MS = LONGEST_WAIT_MS;

/** Most interruptions are over sooner than this, and then nobody needs to know the reason. */
const EXPLAIN_AFTER_MS = 5_000;

/** Catches a sign-in that the owner did meanwhile, and a sign-in end that moves. */
const CLAUDE_CHECK_EVERY_MS = 60 * 60 * 1000;

/** After a check that failed. The server shares one answer for 10 seconds, so this costs it little. */
const CLAUDE_RECHECK_MS = 60 * 1000;

/** What the server said of Claude Code at the last check. "unchecked" if a check while connected failed. */
export type ClaudeState = ClaudeStatus | { readonly state: 'unchecked' };

export type ConnectionState =
  | { readonly status: 'connecting' }
  | { readonly status: 'connected' }
  /** The problem stays null at first, because most interruptions end by themselves. */
  | { readonly status: 'reconnecting'; readonly problem: Problem | null }
  /** Over for good. Nothing changes until the user does something. */
  | { readonly status: 'failed'; readonly problem: Problem };

export interface Request<Answer> {
  readonly method: 'GET' | 'POST' | 'DELETE';
  /** Starts with "/v1/". */
  readonly path: string;
  readonly body?: object;
  readonly answer: z.ZodType<Answer>;
  /** Most answers are small, and anything longer is refused. A conversation's history is not. */
  readonly maxLength?: number;
}

/** No answer came, so the server may or may not have received the request. */
export class UnansweredError extends ProblemError {}

export interface ConnectionOptions {
  /** As the user typed it. */
  readonly address: string;
  /** As the user typed it. Null for a server behind SSH, which gives its key itself. */
  readonly key: string | null;
  readonly project: string;
  /** Whether to go on when the first attempt fails. Someone who just typed the address wants to know at once. */
  readonly keepTrying: boolean;
  readonly onState: (state: ConnectionState) => void;
  readonly onEvent: (event: ServerEvent) => void;
  /** After every check of Claude, also when nothing changed. */
  readonly onClaude?: (claude: ClaudeState) => void;
  /** The one of the system if left out. */
  readonly ssh?: SshProgram | undefined;
}

/** A reply failed in a way that the server's last answer about Claude may not show yet. */
function isClaudeAway(event: ServerEvent): boolean {
  if (event.type !== 'item' || event.item.kind !== 'error') return false;
  return event.item.cause === 'signedOut' || event.item.cause === 'claudeMissing';
}

/** One time the event stream was open. Each is new, so that an answer asked for in an earlier one can be told apart. */
interface Connected {
  readonly login: Login;
}

/** The one place that talks to the server. It holds the event stream open, and reconnects by itself. */
export class Connection {
  readonly #options: ConnectionOptions;
  readonly #entered: Entered | Problem;
  /** Where requests go. With SSH, only while that is connected. */
  #login: Login | null = null;
  #serverPort = USUAL_SERVER_PORT;
  readonly #closing = new AbortController();
  #retry: NodeJS.Timeout | undefined;
  #offer = NOTHING_OFFERED;
  #serverVersion: string | null = null;
  #claude: ClaudeState | null = null;
  /** Counts what was said of Claude, so that a check knows whether a newer answer came while it waited. */
  #claudeAnswers = 0;
  #nextClaudeCheck: NodeJS.Timeout | undefined;
  /** The check of Claude that runs now, if any. */
  #claudeCheck: { readonly connected: Connected; readonly done: Promise<void> } | null = null;
  /** Only while the event stream is open. */
  #connected: Connected | null = null;

  constructor(options: ConnectionOptions) {
    const unlessClosed =
      <Report>(report: (what: Report) => void) =>
      (what: Report) => {
        if (!this.#closing.signal.aborted) report(what);
      };
    this.#options = {
      ...options,
      onState: unlessClosed(options.onState),
      onEvent: unlessClosed(options.onEvent),
      onClaude: unlessClosed(options.onClaude ?? (() => undefined)),
    };
    this.#entered = readEntered(options.address, options.key);
    if ('server' in this.#entered) this.#login = this.#entered.login;
  }

  /** Null if what the user typed can't be used. */
  get server(): ServerAddress | null {
    return 'server' in this.#entered ? this.#entered.server : null;
  }

  /** What the user can choose, as the server said when it was last connected. */
  get offer(): Offer {
    return this.#offer;
  }

  /** As the server said when it was last connected. Null until then. */
  get serverVersion(): string | null {
    return this.#serverVersion;
  }

  /** As the server said at the last check. Null until it has connected once. */
  get claude(): ClaudeState | null {
    return this.#claude;
  }

  /**
   * Asks the server about Claude again. Changes nothing about the connection, also if the check fails. While a check
   * runs, asking again waits for that one, unless the connection was lost and opened again since.
   */
  checkClaude(): Promise<void> {
    const connected = this.#connected;
    if (!connected) return Promise.resolve();
    if (this.#claudeCheck?.connected === connected) return this.#claudeCheck.done;
    const check = { connected, done: this.#askAboutClaude(connected) };
    this.#claudeCheck = check;
    void check.done.finally(() => {
      if (this.#claudeCheck === check) this.#claudeCheck = null;
    });
    return check.done;
  }

  async #askAboutClaude(connected: Connected): Promise<void> {
    const answersBefore = this.#claudeAnswers;
    clearTimeout(this.#nextClaudeCheck);
    const limit = new TimeLimit();
    limit.restart(ANSWER_LIMIT_MS);
    let claude: ClaudeState;
    try {
      claude = await checkClaude(connected.login, AbortSignal.any([this.#closing.signal, limit.signal]));
    } catch {
      claude = { state: 'unchecked' };
    } finally {
      limit.stop();
    }
    // Asked before the connection was lost, or overtaken by the answer that came with a new connection.
    if (connected !== this.#connected || answersBefore !== this.#claudeAnswers) return;
    this.#setClaude(claude);
  }

  open(): void {
    if ('server' in this.#entered) void this.#stayConnected(this.#entered.server);
    else this.#options.onState({ status: 'failed', problem: this.#entered });
  }

  /** Nothing is reported after this, and every request still waiting ends. */
  close(): void {
    this.#closing.abort();
    clearTimeout(this.#retry);
    clearTimeout(this.#nextClaudeCheck);
  }

  /**
   * Sends one request and reads its answer. Throws a ProblemError: a RefusedError if the server said no, and an
   * UnansweredError if there was no answer, so the request may or may not have arrived.
   */
  async request<Answer>({ method, path, body, answer: schema, maxLength }: Request<Answer>): Promise<Answer> {
    if (!('server' in this.#entered)) throw new ProblemError(this.#entered);
    const login = this.#login;
    if (!login) throw new UnansweredError(connectionLost(this.#entered.server));
    const limit = new TimeLimit();
    let hasAnswer = false;
    try {
      limit.restart(ANSWER_LIMIT_MS);
      const answer = await ask(login, path, AbortSignal.any([this.#closing.signal, limit.signal]), {
        method,
        ...(body && { body }),
        onSending: (bytes) => {
          limit.restart(ANSWER_LIMIT_MS + bytes / SLOWEST_UPLOAD_BYTES_PER_MS);
        },
      });
      hasAnswer = true;
      await requireAccepted(answer, login.server);
      const contents = schema.safeParse(
        await readJson(answer, maxLength, () => {
          limit.restart(ANSWER_LIMIT_MS);
        }),
      );
      if (!contents.success) throw new ProblemError(serverFault(login.server));
      return contents.data;
    } catch (error) {
      if (error instanceof ProblemError) throw error;
      const { server } = login;
      // With SSH the way to the server has just closed, which says nothing about the server or its address.
      const problem = limit.expired ? noAnswer(server) : server.ssh ? connectionLost(server) : explainFailure(error, server);
      throw hasAnswer ? new ProblemError(problem) : new UnansweredError(problem);
    } finally {
      limit.stop();
    }
  }

  async #stayConnected(server: ServerAddress): Promise<void> {
    const { onState } = this.#options;
    let { keepTrying } = this.#options;
    let wait = FIRST_WAIT_MS;
    let lostAt = Date.now();
    onState({ status: 'connecting' });
    for (;;) {
      let connectedAt: number | undefined;
      const problem = await this.#connect(server, () => {
        connectedAt = Date.now();
        onState({ status: 'connected' });
      });

      const now = Date.now();
      if (connectedAt !== undefined) {
        keepTrying = true;
        lostAt = now;
        if (now - connectedAt >= PROVEN_AFTER_MS) wait = FIRST_WAIT_MS;
      }
      if (problem && (problem.final || !keepTrying)) {
        onState({ status: 'failed', problem });
        return;
      }
      onState({ status: 'reconnecting', problem: now - lostAt >= EXPLAIN_AFTER_MS ? problem : null });
      if (this.#closing.signal.aborted) return;
      await new Promise((resolve) => {
        this.#retry = setTimeout(resolve, wait);
      });
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
    }
  }

  /** Lasts as long as the connection does. Returns what went wrong, or null if it worked and was then lost. */
  async #connect(server: ServerAddress, onConnected: () => void): Promise<Problem | null> {
    const limit = new TimeLimit();
    const signal = AbortSignal.any([this.#closing.signal, limit.signal]);
    let tooSlow = noAnswer(server);
    let isConnected = false;
    let tunnel: Tunnel | null = null;
    try {
      if (server.ssh) {
        tunnel = await openTunnel({
          server,
          target: server.ssh,
          serverPort: this.#serverPort,
          program: this.#options.ssh ?? systemSsh(),
          onStart: () => {
            limit.restart(SSH_LIMIT_MS);
          },
          signal,
        });
        this.#serverPort = tunnel.serverPort;
        this.#login = tunnel.login;
      }
      const login = this.#login;
      if (!login) return connectionLost(server);
      limit.restart(ANSWER_LIMIT_MS);
      const { models, otherModels, efforts, autoMode, skills, claude, version } = await checkHealth(login, signal);

      tooSlow = noLiveEvents(server);
      limit.restart(ANSWER_LIMIT_MS);
      const stream = await this.#openStream(login, signal);
      const reader = new EventReader();
      for await (const text of stream) {
        if (isConnected) limit.restart(SILENCE_LIMIT_MS);
        for (const event of reader.read(text)) {
          if (!isConnected) {
            isConnected = true;
            this.#offer = { models, otherModels, efforts, autoMode, skills };
            this.#serverVersion = version;
            this.#connected = { login };
            limit.restart(SILENCE_LIMIT_MS);
            onConnected();
            this.#setClaude(claude);
          }
          this.#options.onEvent(event);
          if (isClaudeAway(event)) void this.checkClaude();
        }
      }
      return isConnected ? null : noLiveEvents(server);
    } catch (error) {
      if (isConnected) return null;
      if (error instanceof ProblemError) return error.problem;
      if (limit.expired) return tooSlow;
      if (tunnel) return await tunnel.explain(error);
      return server.ssh ? sshFailed(server) : explainFailure(error, server);
    } finally {
      limit.stop();
      if (tunnel) {
        this.#login = null;
        tunnel.close();
      }
      this.#connected = null;
      clearTimeout(this.#nextClaudeCheck);
    }
  }

  #setClaude(claude: ClaudeState): void {
    this.#claude = claude;
    this.#claudeAnswers += 1;
    this.#options.onClaude?.(claude);
    clearTimeout(this.#nextClaudeCheck);
    // Cleared when the connection is lost and when it closes, so a failed check is never tried without one.
    this.#nextClaudeCheck = setTimeout(() => void this.checkClaude(), claude.state === 'unchecked' ? CLAUDE_RECHECK_MS : CLAUDE_CHECK_EVERY_MS);
  }

  async #openStream(login: Login, signal: AbortSignal): Promise<AsyncIterable<string>> {
    const stream: IncomingMessage = await ask(login, `/v1/events?project=${this.#options.project}`, signal);
    await requireAccepted(stream, login.server);
    return stream.setEncoding('utf8') as AsyncIterable<string>;
  }
}
