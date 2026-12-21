import type { ProjectId } from '@sidepiper/protocol';
import { ChatControl, type ConversationMemory } from './chat/chatControl';
import type { Kept, SavedDrafts } from './chat/drafts';
import { ConnectionControl, type ServerStore } from './connectionControl';
import { PanelMessageSchema, type ExtensionMessage, type PanelState } from './panel/messages';
import { ToolCallControl, type ToolCallControlOptions } from './workspace/toolCallControl';

export interface SidePiperOptions {
  readonly project: { readonly id: ProjectId; readonly name: string | null };
  /** The folder open in VS Code, as it is now. */
  readonly folder: ToolCallControlOptions['folder'];
  readonly hasUnsavedChanges: ToolCallControlOptions['hasUnsavedChanges'];
  readonly servers: ServerStore;
  readonly conversations: ConversationMemory;
  /** The unsent message of each conversation in this folder. */
  readonly drafts: Kept<SavedDrafts>;
  /** The model chosen last, in any folder. */
  readonly lastModel: Kept<string | null>;
  /** To the panel. Lost while it is hidden: it asks for everything again when it is shown. */
  readonly post: (message: ExtensionMessage) => void;
  /** Only ever gets an http or https address. VS Code shows it, and asks, before it opens a browser. */
  readonly openLink: (url: string) => void;
  /** Whether there is a server to disconnect from changed, or may have. */
  readonly onServerChange: () => void;
  /** Asks the user before something that can't be undone. True means go ahead. */
  readonly confirm: (question: Question) => Promise<boolean>;
}

export interface Question {
  readonly message: string;
  readonly detail: string;
  /** The words on the button that goes ahead. */
  readonly action: string;
}

/** Everything SidePiper does in one window, apart from what only VS Code can do. Tests run it without VS Code. */
export class SidePiper {
  readonly #options: SidePiperOptions;
  readonly #control: ConnectionControl;
  readonly #chat: ChatControl;
  readonly #tools: ToolCallControl;
  #isStatePending = false;
  /** Entries from here on have changed since the panel was last told. */
  #changedFrom: number | null = null;
  /** The draft has changed since the panel was last told. */
  #isDraftChanged = false;

  constructor(options: SidePiperOptions) {
    this.#options = options;
    this.#control = new ConnectionControl({
      project: options.project.id,
      store: options.servers,
      onChange: () => {
        this.#chat.useServer(this.#control.serverAddress, this.#control.isConnected, this.#control.models);
        this.#tools.useServer(this.#control.serverAddress);
        options.onServerChange();
        this.#showState();
      },
      onEvent: (event) => {
        this.#chat.onEvent(event);
        this.#tools.onEvent(event);
      },
      onLeave: () => {
        this.#chat.forget();
      },
    });
    this.#tools = new ToolCallControl({
      project: options.project.id,
      folder: options.folder,
      hasUnsavedChanges: options.hasUnsavedChanges,
      request: (request) => this.#control.request(request),
    });
    this.#chat = new ChatControl({
      project: options.project.id,
      memory: options.conversations,
      drafts: options.drafts,
      lastModel: options.lastModel,
      request: (request) => this.#control.request(request),
      onChange: () => {
        this.#showState();
      },
      onEntries: (from) => {
        this.#showEntries(from);
      },
      onDraft: () => {
        this.#isDraftChanged = true;
        this.#showState();
      },
      onPicture: (conversationId, id, picture) => {
        this.#options.post({ type: 'picture', conversationId, id, picture });
      },
    });
  }

  get serverName(): string | null {
    return this.#control.serverName;
  }

  /** Settles once the saved server is known. */
  async start(): Promise<void> {
    await this.#control.followSaved();
  }

  /** Throws if VS Code can't delete the saved key, and then nothing changes. */
  async disconnect(): Promise<void> {
    await this.#control.disconnect();
  }

  close(): void {
    this.#control.close();
    this.#chat.close();
    this.#tools.close();
  }

  /** Checks what the panel says first, because the panel shows text from the network. */
  receive(message: unknown): void {
    const { data } = PanelMessageSchema.safeParse(message);
    switch (data?.type) {
      case 'ready':
        this.showAll();
        break;
      case 'connect':
        this.#control.connect({ address: data.address, key: data.key });
        break;
      case 'cancelConnect':
        this.#control.cancelConnect();
        break;
      case 'changeServer':
        this.#control.changeServer();
        break;
      case 'tryAgain':
        this.#control.tryAgain();
        break;
      case 'draft':
        this.#chat.type(data.key, data.text);
        break;
      case 'attach':
        this.#chat.attach(data.key, data.files);
        break;
      case 'detach':
        this.#chat.detach(data.key, data.id);
        break;
      case 'loadPicture':
        void this.#chat.loadPicture(data.conversationId, data.id);
        break;
      case 'chooseModel':
        this.#chat.chooseModel(data.key, data.model);
        break;
      case 'send':
        void this.#chat.send(data.id, data.key, data.text);
        break;
      case 'stop':
        void this.#chat.stop();
        break;
      case 'newConversation':
        this.#chat.startNew();
        break;
      case 'open':
        this.#chat.openListed(data.id);
        break;
      case 'delete':
        void this.#delete(data.id);
        break;
      case 'openLink':
        this.#openLink(data.url);
        break;
    }
  }

  /** Asks first, and says what is lost and what isn't. */
  async #delete(id: string): Promise<void> {
    const conversation = this.#chat.find(id);
    if (!conversation) return;
    const stops = conversation.status === 'working' ? ' Claude is still working on it, and stops.' : '';
    const isSure = await this.#options.confirm({
      message: conversation.title === '' ? 'Delete this conversation?' : `Delete "${conversation.title}"?`,
      detail:
        `It is removed from your server.${stops} The files of your project are not affected. ` +
        "Claude's own copy of the conversation stays on the server for up to 30 days.",
      action: 'Delete',
    });
    if (isSure) await this.#chat.delete(id);
  }

  /** Checked here again, because the panel shows what a server sent. VS Code would also open its own commands. */
  #openLink(url: string): void {
    const address = URL.parse(url);
    if (address?.protocol === 'http:' || address?.protocol === 'https:') this.#options.openLink(address.href);
  }

  /** For a panel that has just started. */
  showAll(): void {
    this.#changedFrom = 0;
    this.#isDraftChanged = true;
    this.#post();
  }

  #state(): PanelState {
    return { projectName: this.#options.project.name, ...this.#control.view, chat: this.#chat.view };
  }

  /** A burst of changes, as when a load catches up, goes to the panel once. */
  #showState(): void {
    if (this.#isStatePending) return;
    this.#isStatePending = true;
    queueMicrotask(() => {
      this.#isStatePending = false;
      this.#post();
    });
  }

  #showEntries(from: number): void {
    this.#changedFrom = Math.min(this.#changedFrom ?? from, from);
    this.#showState();
  }

  #post(): void {
    const from = this.#changedFrom;
    this.#changedFrom = null;
    const loaded = this.#chat.entries;
    const entries = from !== null && loaded ? { conversationId: loaded.conversationId, from, entries: loaded.entries.slice(from) } : null;
    const draft = this.#isDraftChanged ? this.#chat.draft : null;
    this.#isDraftChanged = false;
    this.#options.post({ type: 'state', state: this.#state(), entries, draft });
  }
}
