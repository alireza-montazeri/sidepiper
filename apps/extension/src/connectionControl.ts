import type { ProjectId } from '@sidepiper/protocol';
import type { ConnectionView, PanelState } from './panel/messages';
import { Connection, type ConnectionState } from './connection/connection';
import type { Problem } from './connection/problems';

export interface ConnectionControlOptions {
  readonly project: ProjectId;
  /** Something that the panel shows is different now. */
  readonly onChange: () => void;
}

/** An address with the key that was entered for it. They stay together, so a key never goes to another server. */
interface Credentials {
  readonly address: string;
  readonly key: string;
}

interface Link {
  readonly credentials: Credentials;
  readonly connection: Connection;
  state: ConnectionState;
}

/** Decides which server this window works with, and tells the panel about it. Only this holds the access key. */
export class ConnectionControl {
  readonly #options: ConnectionControlOptions;
  /** The server this window works with. */
  #current: Link | null = null;
  /** What the user just entered. It takes over once it has connected. */
  #entered: Link | null = null;
  #form: { readonly address: string; readonly problem: Problem | null } | null = { address: '', problem: null };

  constructor(options: ConnectionControlOptions) {
    this.#options = options;
  }

  get view(): Pick<PanelState, 'connection' | 'connectForm'> {
    return {
      connection: this.#current ? describe(this.#current) : { status: 'notConnected' },
      connectForm: this.#form && { ...this.#form, isConnecting: this.#entered !== null, canCancel: this.#current !== null },
    };
  }

  connect(credentials: Credentials): void {
    if (this.#entered) return;
    this.#form = { address: credentials.address, problem: null };
    this.#entered = this.#link(credentials, { keepTrying: false });
    this.#entered.connection.open();
  }

  changeServer(): void {
    if (this.#form) return;
    this.#form = { address: this.#current?.connection.server?.url ?? '', problem: null };
    this.#options.onChange();
  }

  cancelConnect(): void {
    if (!this.#current) return;
    this.#entered?.connection.close();
    this.#entered = null;
    this.#form = null;
    this.#options.onChange();
  }

  tryAgain(): void {
    if (this.#current?.state.status === 'failed') this.#workWith(this.#current.credentials);
  }

  close(): void {
    this.#current?.connection.close();
    this.#entered?.connection.close();
  }

  #workWith(credentials: Credentials): void {
    this.#current?.connection.close();
    this.#current = this.#link(credentials, { keepTrying: true });
    this.#current.connection.open();
  }

  #link(credentials: Credentials, { keepTrying }: { readonly keepTrying: boolean }): Link {
    const link: Link = {
      credentials,
      state: { status: 'connecting' },
      connection: new Connection({
        ...credentials,
        project: this.#options.project,
        keepTrying,
        onState: (state) => {
          link.state = state;
          if (link === this.#entered) this.#onEntered(link);
          if (link === this.#current) this.#onCurrent(link);
          this.#options.onChange();
        },
        onEvent: () => undefined,
      }),
    };
    return link;
  }

  #onEntered(link: Link): void {
    if (link.state.status === 'failed') {
      this.#entered = null;
      this.#form = { address: link.credentials.address, problem: link.state.problem };
    } else if (link.state.status === 'connected') {
      this.#current?.connection.close();
      this.#current = link;
      this.#entered = null;
      this.#form = null;
    }
  }

  /** A problem with the address or key can only be solved in the form. */
  #onCurrent({ state, connection, credentials }: Link): void {
    if (state.status !== 'failed' || state.problem.field === null) return;
    this.#current = null;
    this.#form = { address: connection.server?.url ?? credentials.address, problem: state.problem };
  }
}

function describe({ connection, state }: Link): ConnectionView {
  if (!connection.server) return { status: 'notConnected' };
  const server = { name: connection.server.name, warnUnencrypted: connection.server.warnUnencrypted };
  return state.status === 'failed' ? { status: 'stopped', server, problem: state.problem } : { ...state, server };
}
