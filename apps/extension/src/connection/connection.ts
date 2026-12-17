import { ProblemError, type Problem } from './problems';
import { readServerAddress, type ServerAddress } from './serverAddress';

export type ConnectionState =
  | { readonly status: 'connecting' }
  /** Over for good. Nothing changes until the user does something. */
  | { readonly status: 'failed'; readonly problem: Problem };

export interface ConnectionOptions {
  /** As the user typed it. */
  readonly address: string;
  readonly onState: (state: ConnectionState) => void;
}

/** The one place that talks to the server. */
export class Connection {
  readonly #options: ConnectionOptions;
  #server: ServerAddress | null = null;

  constructor(options: ConnectionOptions) {
    this.#options = options;
  }

  /** Null until the connection is opened, and after that if the address can't be used. */
  get server(): ServerAddress | null {
    return this.#server;
  }

  open(): void {
    try {
      this.#server = readServerAddress(this.#options.address);
    } catch (error) {
      if (!(error instanceof ProblemError)) throw error;
      this.#options.onState({ status: 'failed', problem: error.problem });
    }
  }
}
