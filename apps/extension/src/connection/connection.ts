import { checkHealth } from './checkHealth';
import { explainFailure } from './explainFailure';
import { readLogin, type Login } from './login';
import { noAnswer, ProblemError, type Problem } from './problems';
import type { ServerAddress } from './serverAddress';
import { TimeLimit } from './timeLimit';

/** The server may take 10 seconds to ask Claude about its sign-in before it answers. */
const ANSWER_LIMIT_MS = 15_000;

export type ConnectionState =
  | { readonly status: 'connecting' }
  | { readonly status: 'connected' }
  /** Over for good. Nothing changes until the user does something. */
  | { readonly status: 'failed'; readonly problem: Problem };

export interface ConnectionOptions {
  /** As the user typed it. */
  readonly address: string;
  /** As the user typed it. */
  readonly key: string;
  readonly project: string;
  readonly onState: (state: ConnectionState) => void;
}

/** The one place that talks to the server. */
export class Connection {
  readonly #onState: ConnectionOptions['onState'];
  readonly #login: Login | Problem;
  readonly #closing = new AbortController();

  constructor({ address, key, onState }: ConnectionOptions) {
    this.#onState = onState;
    this.#login = readLogin(address, key);
  }

  /** Null if what the user typed can't be used. */
  get server(): ServerAddress | null {
    return 'server' in this.#login ? this.#login.server : null;
  }

  open(): void {
    if (!('server' in this.#login)) {
      this.#onState({ status: 'failed', problem: this.#login });
      return;
    }
    this.#onState({ status: 'connecting' });
    void this.#connect(this.#login);
  }

  /** Nothing is reported after this. */
  close(): void {
    this.#closing.abort();
  }

  async #connect(login: Login): Promise<void> {
    const problem = await this.#attempt(login);
    if (this.#closing.signal.aborted) return;
    this.#onState(problem ? { status: 'failed', problem } : { status: 'connected' });
  }

  async #attempt(login: Login): Promise<Problem | undefined> {
    const limit = new TimeLimit();
    const signal = AbortSignal.any([this.#closing.signal, limit.signal]);
    try {
      limit.restart(ANSWER_LIMIT_MS);
      await checkHealth(login, signal);
      return undefined;
    } catch (error) {
      if (error instanceof ProblemError) return error.problem;
      return limit.expired ? noAnswer(login.server) : explainFailure(error, login.server);
    } finally {
      limit.stop();
    }
  }
}
