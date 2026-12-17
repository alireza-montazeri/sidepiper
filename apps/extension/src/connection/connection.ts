import type { IncomingMessage } from 'node:http';
import type { ServerEvent } from '@sidepiper/protocol';
import { requireAccepted } from './answers';
import { ask } from './ask';
import { checkHealth } from './checkHealth';
import { EventReader } from './eventReader';
import { explainFailure } from './explainFailure';
import { readLogin, type Login } from './login';
import { noAnswer, noLiveEvents, ProblemError, type Problem } from './problems';
import type { ServerAddress } from './serverAddress';
import { TimeLimit } from './timeLimit';

/** The server may take 10 seconds to ask Claude about its sign-in before it answers. */
const ANSWER_LIMIT_MS = 15_000;

/** The server says something every 15 seconds, so this means two keep-alives in a row are missing. */
const SILENCE_LIMIT_MS = 40_000;

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 30_000;

/** Something that accepts a connection and drops it again must not be asked every second for ever. */
const PROVEN_AFTER_MS = LONGEST_WAIT_MS;

/** Most interruptions are over sooner than this, and then nobody needs to know the reason. */
const EXPLAIN_AFTER_MS = 5_000;

export type ConnectionState =
  | { readonly status: 'connecting' }
  | { readonly status: 'connected' }
  /** The problem stays null at first, because most interruptions end by themselves. */
  | { readonly status: 'reconnecting'; readonly problem: Problem | null }
  /** Over for good. Nothing changes until the user does something. */
  | { readonly status: 'failed'; readonly problem: Problem };

export interface ConnectionOptions {
  /** As the user typed it. */
  readonly address: string;
  /** As the user typed it. */
  readonly key: string;
  readonly project: string;
  /** Whether to go on when the first attempt fails. Someone who just typed the address wants to know at once. */
  readonly keepTrying: boolean;
  readonly onState: (state: ConnectionState) => void;
  readonly onEvent: (event: ServerEvent) => void;
}

/** The one place that talks to the server. It holds the event stream open, and reconnects by itself. */
export class Connection {
  readonly #options: ConnectionOptions;
  readonly #login: Login | Problem;
  readonly #closing = new AbortController();
  #retry: NodeJS.Timeout | undefined;

  constructor(options: ConnectionOptions) {
    const unlessClosed =
      <Report>(report: (what: Report) => void) =>
      (what: Report) => {
        if (!this.#closing.signal.aborted) report(what);
      };
    this.#options = { ...options, onState: unlessClosed(options.onState), onEvent: unlessClosed(options.onEvent) };
    this.#login = readLogin(options.address, options.key);
  }

  /** Null if what the user typed can't be used. */
  get server(): ServerAddress | null {
    return 'server' in this.#login ? this.#login.server : null;
  }

  open(): void {
    if ('server' in this.#login) void this.#stayConnected(this.#login);
    else this.#options.onState({ status: 'failed', problem: this.#login });
  }

  /** Nothing is reported after this. */
  close(): void {
    this.#closing.abort();
    clearTimeout(this.#retry);
  }

  async #stayConnected(login: Login): Promise<void> {
    const { onState } = this.#options;
    let { keepTrying } = this.#options;
    let wait = FIRST_WAIT_MS;
    let lostAt = Date.now();
    onState({ status: 'connecting' });
    for (;;) {
      let connectedAt: number | undefined;
      const problem = await this.#connect(login, () => {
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
  async #connect(login: Login, onConnected: () => void): Promise<Problem | null> {
    const limit = new TimeLimit();
    const signal = AbortSignal.any([this.#closing.signal, limit.signal]);
    let tooSlow = noAnswer(login.server);
    let isConnected = false;
    try {
      limit.restart(ANSWER_LIMIT_MS);
      await checkHealth(login, signal);

      tooSlow = noLiveEvents(login.server);
      limit.restart(ANSWER_LIMIT_MS);
      const stream = await this.#openStream(login, signal);
      const reader = new EventReader();
      for await (const text of stream) {
        if (isConnected) limit.restart(SILENCE_LIMIT_MS);
        for (const event of reader.read(text)) {
          if (!isConnected) {
            isConnected = true;
            limit.restart(SILENCE_LIMIT_MS);
            onConnected();
          }
          this.#options.onEvent(event);
        }
      }
      return isConnected ? null : noLiveEvents(login.server);
    } catch (error) {
      if (isConnected) return null;
      if (error instanceof ProblemError) return error.problem;
      return limit.expired ? tooSlow : explainFailure(error, login.server);
    } finally {
      limit.stop();
    }
  }

  async #openStream(login: Login, signal: AbortSignal): Promise<AsyncIterable<string>> {
    const stream: IncomingMessage = await ask(login, `/v1/events?project=${this.#options.project}`, signal);
    await requireAccepted(stream, login.server);
    return stream.setEncoding('utf8') as AsyncIterable<string>;
  }
}
