import { BillingSchema, type Billing, type ProjectId, type ServerEvent } from '@sidepiper/protocol';
import * as z from 'zod';
import type { Kept } from './chat/drafts';
import { Connection, type ClaudeState, type ConnectionState, type Request } from './connection/connection';
import { NOTHING_OFFERED, type Offer } from './connection/offer';
import { notConnected, ProblemError, type Problem } from './connection/problems';
import { kindOfAddress } from './connection/serverAddress';
import type { SshProgram } from './connection/sshTunnel';
import type { SupportDetails } from './support/report';
import type { ClaudeView, ConnectionView, PanelState } from './panel/messages';

/** An address with the key that was entered for it. They stay together, so a key never goes to another server. */
export interface Credentials {
  readonly address: string;
  /** Null for a server behind SSH, which gives its key itself each time. */
  readonly key: string | null;
}

/** Keeps the server between starts. Every open window shares it. */
export interface ServerStore {
  /** Stays after the key was forgotten. Empty if there never was one. */
  readonly lastAddress: string;
  load(): Promise<Credentials | null>;
  /** May fail, with an error or without. Only loading it again shows whether the key was kept. */
  save(credentials: Credentials): Promise<void>;
  forgetKey(): Promise<void>;
  /** Also calls back for changes from this window. */
  onChange(listener: () => void): { dispose(): void };
}

/** The billing notice that the user put away last, and for which server. Any other billing or server shows it again. */
export interface SeenBilling {
  readonly server: string;
  readonly billing: Billing;
}

const SeenBillingSchema = z.object({ server: z.string(), billing: BillingSchema });

export interface ConnectionControlOptions {
  readonly project: ProjectId;
  readonly store: ServerStore;
  /** Unchecked, because VS Code keeps it in a file. */
  readonly billingSeen: Kept<unknown>;
  /** Something that the panel shows is different now. */
  readonly onChange: () => void;
  /** Only events from the server this window works with. */
  readonly onEvent?: (event: ServerEvent) => void;
  /** No server is saved any more: the user disconnected, in this window or another one. */
  readonly onLeave?: () => void;
  /** The one of the system if left out. */
  readonly ssh?: SshProgram | undefined;
}

interface Link {
  readonly credentials: Credentials;
  readonly connection: Connection;
  state: ConnectionState;
  /** False if the key will be gone when VS Code closes. */
  isSaved: boolean;
}

/** Decides which server this window works with, and tells the panel about it. Only this holds the access key. */
export class ConnectionControl {
  readonly #options: ConnectionControlOptions;
  readonly #storeListener: { dispose(): void };
  /** The server this window works with. */
  #current: Link | null = null;
  /** What the user just entered. It takes over once it has connected. */
  #entered: Link | null = null;
  #form: { readonly address: string; readonly problem: Problem | null } | null = null;
  #latestLoad = 0;
  /** Settles once the store has what the user entered last. */
  #saving: Promise<void> = Promise.resolve();

  constructor(options: ConnectionControlOptions) {
    this.#options = options;
    this.#storeListener = options.store.onChange(() => void this.followSaved());
  }

  get view(): Pick<PanelState, 'connection' | 'connectForm'> {
    return {
      connection: this.#current ? describe(this.#current, this.#seenBilling()) : { status: 'notConnected' },
      connectForm: this.#form && { ...this.#form, isConnecting: this.#entered !== null, canCancel: this.#current !== null },
    };
  }

  /** Null if there is nothing to disconnect from. */
  get serverName(): string | null {
    return this.#current?.connection.server?.name ?? null;
  }

  /** The address of the server this window works with, whether it is connected right now or not. */
  get serverAddress(): string | null {
    return this.#current?.credentials.address ?? null;
  }

  /** What the user can choose with the server this window works with. Nothing until it has connected once. */
  get offer(): Offer {
    return this.#current?.connection.offer ?? NOTHING_OFFERED;
  }

  get isConnected(): boolean {
    return this.#current?.state.status === 'connected';
  }

  /** Sends a request to the server this window works with. Throws a ProblemError. */
  async request<Answer>(request: Request<Answer>): Promise<Answer> {
    if (!this.#current) throw new ProblemError(notConnected());
    return this.#current.connection.request(request);
  }

  /** Works with the saved server from now on. Every window does this when one of them connects or disconnects. */
  async followSaved(): Promise<void> {
    const load = ++this.#latestLoad;
    await this.#saving;
    const saved = await this.#options.store.load();
    if (load !== this.#latestLoad) return;
    if (saved) {
      if (isSame(saved, this.#current?.credentials)) return;
      this.#entered?.connection.close();
      this.#entered = null;
      this.#form = null;
      this.#workWith(saved, { isSaved: true });
    } else if (this.#current !== null || this.#form === null) {
      this.#leave();
    }
  }

  connect(credentials: Credentials): void {
    if (this.#entered) return;
    this.#form = { address: credentials.address, problem: null };
    this.#entered = this.#link(credentials, { keepTrying: false, isSaved: true });
    this.#entered.connection.open();
  }

  changeServer(): void {
    if (this.#form) return;
    this.#form = { address: this.#current?.credentials.address ?? '', problem: null };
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
    if (this.#current?.state.status === 'failed') this.#workWith(this.#current.credentials, this.#current);
  }

  checkClaude(): void {
    void this.#current?.connection.checkClaude();
  }

  /** What the details for support say about the server. Never its address. */
  get support(): Pick<SupportDetails, 'connection' | 'address' | 'server' | 'claude'> {
    const connection = this.view.connection.status;
    if (!this.#current) return { connection, address: null, server: null, claude: null };
    const { credentials, connection: link } = this.#current;
    return { connection, address: kindOfAddress(credentials.address), server: link.serverVersion, claude: link.claude };
  }

  /** Only if it is still the billing that the user saw. */
  putAwayBilling(billing: Billing): void {
    const claude = this.#current?.connection.claude;
    if (!this.#current || claude?.state !== 'signedIn' || claude.billing !== billing) return;
    this.#options.billingSeen.save({ server: this.#current.credentials.address, billing } satisfies SeenBilling);
    this.#options.onChange();
  }

  #seenBilling(): SeenBilling | null {
    return SeenBillingSchema.safeParse(this.#options.billingSeen.load()).data ?? null;
  }

  /** Forgets the key, here and in every other window. Throws if VS Code can't delete it, and then nothing changes. */
  async disconnect(): Promise<void> {
    // A key that is still being saved would come back after it was forgotten.
    await this.#saving;
    await this.#options.store.forgetKey();
    this.#entered?.connection.close();
    this.#entered = null;
    this.#leave();
  }

  close(): void {
    this.#storeListener.dispose();
    this.#current?.connection.close();
    this.#entered?.connection.close();
  }

  #leave(): void {
    this.#current?.connection.close();
    this.#current = null;
    this.#form = { address: this.#options.store.lastAddress, problem: null };
    this.#options.onLeave?.();
    this.#options.onChange();
  }

  /** A server that worked before may be off for a while, so this keeps trying. */
  #workWith(credentials: Credentials, { isSaved }: Pick<Link, 'isSaved'>): void {
    this.#current?.connection.close();
    this.#current = this.#link(credentials, { keepTrying: true, isSaved });
    this.#current.connection.open();
  }

  #link(typed: Credentials, { keepTrying, isSaved }: { readonly keepTrying: boolean; readonly isSaved: boolean }): Link {
    const connection = new Connection({
      ...typed,
      ssh: this.#options.ssh,
      project: this.#options.project,
      keepTrying,
      onState: (state) => {
        link.state = state;
        if (link === this.#entered) this.#onEntered(link);
        else if (link === this.#current) this.#onCurrent(link);
        this.#options.onChange();
      },
      onEvent: (event) => {
        if (link === this.#current) this.#options.onEvent?.(event);
      },
      onClaude: () => {
        if (link === this.#current) this.#options.onChange();
      },
    });
    const { server } = connection;
    const credentials = { address: server?.address ?? typed.address, key: server?.ssh ? null : (typed.key?.trim() ?? null) };
    const link: Link = { credentials, connection, isSaved, state: { status: 'connecting' } };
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
      // Whatever is being loaded right now is older than this.
      this.#latestLoad++;
      this.#saving = this.#save(link);
    }
  }

  async #save(link: Link): Promise<void> {
    const { store, onChange } = this.#options;
    await store.save(link.credentials).catch(() => undefined);
    const saved = await store.load();
    link.isSaved = saved !== null && isSame(saved, link.credentials);
    if (!link.isSaved) onChange();
  }

  /**
   * A problem with the address or key can only be solved in the form. What is saved stays, because another window may
   * just have saved a new key.
   */
  #onCurrent({ state, credentials }: Link): void {
    if (state.status !== 'failed' || state.problem.field === null) return;
    this.#current = null;
    this.#form = { address: credentials.address, problem: state.problem };
  }
}

function isSame(one: Credentials, other: Credentials | undefined): boolean {
  return one.address === other?.address && one.key === other.key;
}

function describe({ connection, state, isSaved, credentials }: Link, seen: SeenBilling | null): ConnectionView {
  if (!connection.server) return { status: 'notConnected' };
  const server = { name: connection.server.name };
  switch (state.status) {
    case 'connected':
      return { status: 'connected', server, isSaved, claude: claudeView(connection.claude, seen?.server === credentials.address ? seen.billing : null) };
    case 'failed':
      return { status: 'stopped', server, problem: state.problem };
    default:
      return { ...state, server };
  }
}

/** Only what the panel shows. A check that failed is as good as one the server couldn't make. */
function claudeView(claude: ClaudeState | null, seenBilling: Billing | null): ClaudeView {
  switch (claude?.state) {
    case 'notInstalled':
    case 'signedOut':
      return { state: claude.state };
    case 'signedIn':
      return { state: 'signedIn', billing: claude.billing, signInEnds: claude.signInEnds ?? null, isBillingSeen: claude.billing === seenBilling };
    default:
      return { state: 'unknown' };
  }
}
