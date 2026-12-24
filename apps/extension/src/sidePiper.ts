import { randomUUID } from 'node:crypto';
import { arch, release } from 'node:os';
import { PROTOCOL_VERSION, type ComputerSystem, type ProjectId, type SessionMode } from '@sidepiper/protocol';
import { AgentsControl } from './agents/agentsControl';
import { tasksOf } from './agents/tasks';
import { ChatControl, type ConversationKind, type ConversationMemory } from './chat/chatControl';
import type { LastChoice } from './chat/choices';
import type { Kept, SavedDrafts } from './chat/drafts';
import { mayCostExtra, nameModel } from './chat/models';
import { ChangesControl, type ChangesControlOptions } from './changesControl';
import { ConnectionControl, type ConnectionControlOptions, type ServerStore } from './connectionControl';
import type { App } from './commands/app';
import { PanelMessageSchema, type Accept, type AgentsView, type Box, type AppView, type Changes, type ExtensionMessage, type PanelState } from './panel/messages';
import type { Changes as ProjectChanges } from './workspace/changes';
import type { SavedRequests } from './workspace/openRequests';
import { ProblemLog } from './support/problemLog';
import { supportReport } from './support/report';
import { visible } from './text/visible';
import { VERSION } from './version';
import { ToolCallControl, type ToolCallControlOptions } from './workspace/toolCallControl';

/** What a tab keeps for this folder between starts of VS Code. */
export interface KeptByTab {
  readonly conversation: ConversationMemory;
  /** The unsent message of each conversation. */
  readonly drafts: Kept<SavedDrafts>;
}

export interface SidePiperOptions {
  readonly project: { readonly id: ProjectId; readonly name: string | null };
  /** The folder open in VS Code, as it is now. */
  readonly folder: ToolCallControlOptions['folder'];
  readonly hasUnsavedChanges: ToolCallControlOptions['hasUnsavedChanges'];
  readonly askBeforeEveryChange: ToolCallControlOptions['askBeforeEveryChange'];
  /** Saves the user's choice. Call acceptChanged once it counts, or tell the user why it can't be saved. */
  readonly setAskBeforeEveryChange: (asks: boolean) => void;
  /** What Claude changed in the project, and the originals. */
  readonly changes: ProjectChanges;
  readonly handledCalls: ToolCallControlOptions['handledCalls'];
  readonly servers: ServerStore;
  /** The ssh program of the system if left out. */
  readonly ssh?: ConnectionControlOptions['ssh'];
  /** The billing notice put away last. */
  readonly billingSeen: Kept<unknown>;
  /** For the Agents tab, the conversation is the one made for a first message that the server hasn't accepted yet. */
  readonly kept: Readonly<Record<SessionMode | 'agents', KeptByTab>>;
  /** What the user has asked for in Code in this folder, and Claude hasn't finished. */
  readonly openRequests: Kept<SavedRequests | null>;
  readonly lastChoice: LastChoice;
  /** To the panel. Lost while it is hidden: it asks for everything again when it is shown. */
  readonly post: (message: ExtensionMessage) => void;
  /** Only ever gets an http or https address. VS Code shows it, and asks, before it opens a browser. */
  readonly openLink: (url: string) => void;
  /** Only ever gets an address on this computer that SidePiper found for an app it started, so nobody needs to be asked. */
  readonly openAddress: (url: string) => void;
  /** Lets the user choose a folder. VS Code then starts SidePiper again. */
  readonly openFolder: () => void;
  /** Shows the user where to trust the folder. */
  readonly manageTrust: () => void;
  /** Shows the view on the left, where the server is entered. */
  readonly showConnection: () => void;
  /** Shows the view with Chat, Code and Agents. */
  readonly openChat: () => void;
  /** Shows SidePiper's part of VS Code's settings. */
  readonly openSettings: () => void;
  /** Asks the user first. */
  readonly askToDisconnect: () => void;
  /** Whether there is a server to disconnect from changed, or may have. */
  readonly onServerChange: () => void;
  /** Asks the user before something that can't be undone. True means go ahead. */
  readonly confirm: (question: Question) => Promise<boolean>;
  /** Asks for a model's full name. Null if the user typed none. */
  readonly askModelName: () => Promise<string | null>;
  readonly choose: ChangesControlOptions['choose'];
  readonly showChange: ChangesControlOptions['showChange'];
  /** The number on SidePiper's icon: how many questions wait for the user. */
  readonly showWaiting: (count: number) => void;
  /** A message from VS Code that a question waits in this conversation, because its card isn't on screen. */
  readonly tellWaiting: (conversation: string) => void;
  readonly vsCodeVersion: string;
  /** Puts the details for support on the clipboard, and nowhere else, and says what they leave out. */
  readonly copyDetails: (report: string) => void;
}

/** The panel says within moments whether it shows a new question. Only then does VS Code tell the user about it. */
const NOTICE_AFTER_MS = 1_000;

export interface Question {
  readonly message: string;
  readonly detail: string;
  /** The words on the button that goes ahead. */
  readonly action: string;
}

/** The conversations of one tab, and what the panel hasn't been told about them yet. */
interface Tab {
  readonly control: ChatControl;
  /** Entries from here on have changed. Null if none have. */
  changedFrom: number | null;
  isDraftChanged: boolean;
}

const SYSTEMS: Partial<Record<NodeJS.Platform, ComputerSystem>> = { win32: 'windows', darwin: 'macos', linux: 'linux' };

/** Everything SidePiper does in one window, apart from what only VS Code can do. Tests run it without VS Code. */
export class SidePiper {
  readonly #options: SidePiperOptions;
  readonly #control: ConnectionControl;
  readonly #tabs: Readonly<Record<SessionMode, Tab>>;
  readonly #tools: ToolCallControl;
  readonly #changes: ChangesControl;
  readonly #agents: AgentsControl;
  #isAgentsDraftChanged = false;
  #isStatePending = false;
  /** The question whose card the panel shows. */
  #seeing: string | null = null;
  /** Questions that VS Code was asked to tell about, if need be. */
  readonly #noticed = new Map<string, ReturnType<typeof setTimeout>>();
  #waiting = 0;
  #reveal: string | null = null;
  readonly #problems = new ProblemLog();

  constructor(options: SidePiperOptions) {
    this.#options = options;
    this.#control = new ConnectionControl({
      project: options.project.id,
      store: options.servers,
      billingSeen: options.billingSeen,
      ssh: options.ssh,
      onChange: () => {
        const { serverAddress, isConnected, offer } = this.#control;
        for (const { control } of this.#allTabs) control.useServer(serverAddress, isConnected, offer);
        this.#agents.useServer(serverAddress, offer);
        this.#tools.useServer(serverAddress);
        this.#tools.autoMode.useOffer(offer);
        options.onServerChange();
        this.#showState();
      },
      onEvent: (event) => {
        if (event.type === 'item' && event.item.kind === 'error') this.#problems.noteReply(event.item, Date.now());
        for (const { control } of this.#allTabs) control.onEvent(event);
        this.#tools.onEvent(event);
        this.#agents.onEvent(event);
      },
      onLeave: () => {
        for (const { control } of this.#allTabs) control.forget();
        this.#agents.forget();
        this.#tools.leave();
      },
    });
    this.#tools = new ToolCallControl({
      project: options.project.id,
      folder: options.folder,
      hasUnsavedChanges: options.hasUnsavedChanges,
      askBeforeEveryChange: options.askBeforeEveryChange,
      changes: options.changes,
      handledCalls: options.handledCalls,
      onChange: () => {
        this.#showState();
      },
      openRequests: options.openRequests,
      request: (request) => this.#control.request(request),
      onFault: (fault) => {
        this.#problems.noteFault(fault, Date.now());
      },
    });
    this.#changes = new ChangesControl({
      changes: options.changes,
      approvals: this.#tools.approvals,
      hasUnsavedChanges: options.hasUnsavedChanges,
      // Once the user has stopped Claude, it can't change anything more, whatever the server says.
      isBusy: (conversation) => this.#tools.requests.has(conversation),
      commandsRan: (conversation) => this.#tools.commands.hasRun(conversation),
      titleOf: (conversation) => this.#tabs.code.control.sessions?.find(({ id }) => id === conversation)?.title ?? null,
      choose: options.choose,
      showChange: options.showChange,
      onChange: () => {
        this.#showState();
      },
    });
    const code = { mode: 'code', env: { system: SYSTEMS[process.platform] ?? 'other' } } as const;
    this.#tabs = {
      chat: this.#newTab({ mode: 'chat' }),
      code: this.#newTab(code),
    };
    this.#agents = new AgentsControl({
      project: options.project.id,
      kind: code,
      openRequests: this.#tools.requests,
      autoMode: this.#tools.autoMode,
      drafts: options.kept.agents.drafts,
      pending: options.kept.agents.conversation,
      lastChoice: options.lastChoice,
      find: (id) => this.#tabs.code.control.find(id),
      learn: (session) => {
        this.#tabs.code.control.learn(session);
      },
      isFolderReady: () => options.folder().status === 'ready',
      request: (request) => this.#control.request(request),
      onChange: () => {
        this.#showState();
      },
      onDraft: () => {
        this.#isAgentsDraftChanged = true;
        this.#showState();
      },
    });
  }

  #newTab(kind: ConversationKind): Tab {
    const { project, kept, lastChoice, post } = this.#options;
    const tab: Tab = {
      control: new ChatControl({
        project: project.id,
        kind,
        memory: kept[kind.mode].conversation,
        drafts: kept[kind.mode].drafts,
        openRequests: kind.mode === 'code' ? this.#tools.requests : null,
        autoMode: kind.mode === 'code' ? this.#tools.autoMode : null,
        lastChoice,
        request: (request) => this.#control.request(request),
        onChange: () => {
          this.#showState();
        },
        onEntries: (from) => {
          tab.changedFrom = Math.min(tab.changedFrom ?? from, from);
          this.#showState();
        },
        onDraft: () => {
          tab.isDraftChanged = true;
          this.#showState();
        },
        onPicture: (conversationId, id, picture) => {
          post({ type: 'picture', conversationId, id, picture });
        },
      }),
      changedFrom: null,
      isDraftChanged: false,
    };
    return tab;
  }

  get #allTabs(): readonly Tab[] {
    return [this.#tabs.chat, this.#tabs.code];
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

  /** The panel is hidden or gone, so it shows no card. */
  panelHidden(): void {
    this.#seeing = null;
  }

  /** Opens the conversation in which a question waits, or waited: a message clicked late still leads there. */
  reveal(conversation: string): void {
    this.#changes.goOn();
    this.#tabs.code.control.openListed(conversation);
    this.#reveal = randomUUID();
    this.#showState();
  }

  /** Settles once every command and app that SidePiper started has ended. */
  close(): Promise<void> {
    for (const timer of this.#noticed.values()) clearTimeout(timer);
    this.#control.close();
    for (const { control } of this.#allTabs) control.close();
    this.#agents.close();
    return this.#tools.dispose();
  }

  /** Checks what a view says first, because the views show text from the network. */
  receive(message: unknown, from: 'chat' | 'connection' = 'chat'): void {
    const { data } = PanelMessageSchema.safeParse(message);
    switch (data?.type) {
      case 'ready':
        // The conversations are only in the chat, which may have them already.
        if (from === 'chat') this.showAll();
        else this.#showState();
        break;
      case 'connect':
        this.#control.connect({ address: data.address, key: data.key });
        break;
      case 'cancelConnect':
        this.#control.cancelConnect();
        break;
      case 'changeServer':
        this.#control.changeServer();
        this.#options.showConnection();
        break;
      case 'showConnection':
        this.#options.showConnection();
        break;
      case 'openChat':
        this.#options.openChat();
        break;
      case 'openSettings':
        this.#options.openSettings();
        break;
      case 'disconnect':
        this.#options.askToDisconnect();
        break;
      case 'tryAgain':
        this.#control.tryAgain();
        break;
      case 'checkClaude':
        this.#control.checkClaude();
        break;
      case 'putAwayBilling':
        this.#control.putAwayBilling(data.billing);
        break;
      case 'copyDetails':
        this.copyDetails();
        break;
      case 'draft':
        this.#boxOf(data.mode).type(data.key, data.text);
        break;
      case 'attach':
        this.#boxOf(data.mode).attach(data.key, data.files);
        break;
      case 'detach':
        this.#boxOf(data.mode).detach(data.key, data.id);
        break;
      case 'loadPicture':
        void this.#tabs[data.mode].control.loadPicture(data.conversationId, data.id);
        break;
      case 'chooseModel':
        void this.#chooseModel(this.#boxOf(data.mode), data.key, data.model);
        break;
      case 'askModelName':
        void this.#askModelName(this.#boxOf(data.mode), data.key);
        break;
      case 'chooseAccept':
        void this.#chooseAccept(data.mode, data.key, data.accept);
        break;
      case 'chooseEffort':
        this.#boxOf(data.mode).choose(data.key, { effort: data.effort });
        break;
      case 'send':
        this.#changes.goOn();
        void this.#boxOf(data.mode).send(data.id, data.key, data.text);
        break;
      case 'stop':
        void this.#tabs[data.mode].control.stop();
        break;
      case 'newConversation':
        this.#changes.goOn();
        this.#tabs[data.mode].control.startNew();
        break;
      case 'open':
        this.#changes.goOn();
        this.#tabs[data.mode].control.openListed(data.id);
        break;
      case 'delete':
        void this.#delete(this.#tabs[data.mode].control, data.id);
        break;
      case 'openTask':
        this.#changes.goOn();
        this.#tabs.code.control.openListed(data.id);
        break;
      case 'stopTask':
        void this.#agents.stop(data.id);
        break;
      case 'answerApproval':
        // Sent just before the connection was lost, or by a panel from before. Claude may no longer wait for it (D-96).
        if (this.#control.isConnected) this.#changes.answer(data.id, data.isAllowed, data.forConversation === true);
        break;
      case 'openApp': {
        const address = this.#tools.commands.app(data.id)?.address;
        if (address?.startsWith('http://localhost:') === true) this.#options.openAddress(address);
        break;
      }
      case 'stopApp':
        void this.#tools.commands.app(data.id)?.stop();
        break;
      case 'removeApp':
        this.#tools.commands.removeApp(data.id);
        break;
      case 'seeing':
        this.#seeing = data.approvalId;
        break;
      case 'viewApproval':
        this.#changes.showApproval(data.id);
        break;
      case 'viewModified':
        void this.#changes.showModified(data.conversationId, data.path);
        break;
      case 'keepAll':
        void this.#changes.keep(data.conversationId);
        break;
      case 'undoAll':
        void this.#changes.undo(data.conversationId);
        break;
      case 'openFolder':
        this.#options.openFolder();
        break;
      case 'manageTrust':
        this.#options.manageTrust();
        break;
      case 'openLink':
        this.#openLink(data.url);
        break;
    }
  }

  /** Claude Code never asks about the cost, as SidePiper runs it, so SidePiper does, each time (D-125). */
  async #chooseModel(box: ChatControl | AgentsControl, key: string, model: string): Promise<void> {
    if (mayCostExtra(model)) {
      const isSure = await this.#options.confirm({
        message: `Use ${nameModel(model)}, which may cost extra?`,
        detail:
          'Depending on your Claude plan, it is paid for with usage credits, on top of the plan. Settings, Usage on claude.ai shows your credits and what you have spent. ' +
          'SidePiper uses this model for one conversation only, and asks again the next time you choose it.',
        action: `Use ${nameModel(model)}`,
      });
      if (!isSure) return;
    }
    box.choose(key, { model });
  }

  /** Nobody sees a command before it runs in Auto mode, so the user is told what that means each time they turn it on (D-127). */
  async #chooseAccept(mode: 'code' | 'agents', key: string, accept: Accept): Promise<void> {
    const box = mode === 'agents' ? this.#agents : this.#tabs.code.control;
    if (accept !== 'autoMode') {
      box.useAutoMode(key, false);
      this.#options.setAskBeforeEveryChange(accept === 'manual');
      return;
    }
    const isSure = await this.#options.confirm({
      message: mode === 'agents' ? 'Turn on Auto mode for the next task?' : 'Turn on Auto mode for this conversation?',
      detail:
        'Claude then changes and deletes files and runs commands on this computer without asking you. ' +
        "Claude's own safety check looks at each step first and stops what looks risky, but it can miss something. " +
        "A command can do anything that you can do on this computer, and Undo doesn't cover it.\n\n" +
        (mode === 'agents'
          ? 'It counts for the next task only, until you open it and choose something else, or close VS Code.'
          : 'It counts from your next message, for this conversation only, until you choose something else or close VS Code.'),
      action: 'Turn on Auto mode',
    });
    if (isSure) box.useAutoMode(key, true);
  }

  async #askModelName(box: ChatControl | AgentsControl, key: string): Promise<void> {
    const model = await this.#options.askModelName();
    if (model !== null) await this.#chooseModel(box, key, model);
  }

  /** Asks first, and says what is lost and what isn't. */
  async #delete(control: ChatControl, id: string): Promise<void> {
    const conversation = control.find(id);
    if (!conversation) return;
    const files = this.#options.changes.conversations.includes(id)
      ? 'The files of your project stay as they are now, but you can no longer undo what Claude changed in this conversation.'
      : 'The files of your project are not affected.';
    const stops =
      (conversation.status === 'working' ? ' Claude is still working on it, and stops.' : '') +
      (this.#tools.commands.apps(id).some((app) => app.isRunning) ? ' Its apps stop.' : '');
    const isSure = await this.#options.confirm({
      message: conversation.title === '' ? 'Delete this conversation?' : `Delete "${visible(conversation.title)}"?`,
      detail:
        `It is removed from your server.${stops} ${files} ` +
        "Claude's own copy of the conversation stays on the server. Whoever set up the server can delete it there.",
      action: 'Delete',
    });
    // The originals go only when the user says so here. A server that was taken over could delete a conversation too.
    if (isSure && (await control.delete(id))) await this.#changes.keep(id);
  }

  /** Checked here again, because the panel shows what a server sent. VS Code would also open its own commands. */
  #openLink(url: string): void {
    const address = URL.parse(url);
    if (address?.protocol === 'http:' || address?.protocol === 'https:') this.#options.openLink(address.href);
  }

  copyDetails(): void {
    // The problems showing now count too, also if the panel hasn't been told about them yet.
    this.#noteProblems(this.#state());
    const conversations = (['chat', 'code'] as const).flatMap((mode) => {
      const { control } = this.#tabs[mode];
      const open = control.view.conversation;
      if (!open) return [];
      const lastRequest = control.sessions?.find(({ id }) => id === open.id)?.lastRequest ?? null;
      return [{ tab: mode === 'chat' ? ('Chat' as const) : ('Code' as const), id: open.id, lastRequest }];
    });
    this.#options.copyDetails(
      supportReport({
        made: Date.now(),
        extension: VERSION,
        protocol: PROTOCOL_VERSION,
        vsCode: this.#options.vsCodeVersion,
        system: `${process.platform} ${release()} ${arch()}`,
        ...this.#control.support,
        conversations,
        problems: this.#problems.entries,
      }),
    );
  }

  #noteProblems({ connection, connectForm, chat, code, agents }: PanelState): void {
    const sent = ({ send }: Pick<PanelState['chat'], 'send'>) => (send?.status === 'failed' ? send.problem : null);
    this.#problems.noteShown(
      [
        ['connection', 'problem' in connection ? connection.problem : null],
        ['connectForm', connectForm?.problem ?? null],
        ['chat', chat.notice],
        ['chat', sent(chat)],
        ['code', code.notice],
        ['code', sent(code)],
        ['agents', agents.problem],
        ['agents', sent(agents.box)],
      ],
      Date.now(),
    );
  }

  /** For a panel that has just started. */
  showAll(): void {
    for (const tab of this.#allTabs) {
      tab.changedFrom = 0;
      tab.isDraftChanged = true;
    }
    this.#isAgentsDraftChanged = true;
    this.#post();
  }

  /** The message box that the panel means. */
  #boxOf(box: Box): ChatControl | AgentsControl {
    return box === 'agents' ? this.#agents : this.#tabs[box].control;
  }

  /** Call when another folder is open, or the user has trusted this one. */
  folderChanged(): void {
    this.#showState();
  }

  /** Call when the user may have changed between Manual accept and Auto accept. */
  acceptChanged(): void {
    this.#showState();
  }

  #state(): PanelState {
    const { project, folder, changes, askBeforeEveryChange } = this.#options;
    const code = this.#tabs.code.control;
    const { conversation, conversations } = code.view;
    const accept = askBeforeEveryChange() ? 'manual' : 'auto';
    const { skills = [] } = this.#control.offer;
    // Until the server has said which conversations there are, none is missing.
    const gone = conversations === null ? [] : changes.conversations.filter((id) => !code.find(id));
    return {
      projectName: project.name,
      ...this.#control.view,
      folder: folder().status,
      chat: this.#tabs.chat.control.view,
      code: code.view,
      work: { ...this.#changes.view(conversation?.id ?? null, gone), apps: conversation ? this.#tools.commands.apps(conversation.id).map(viewOf) : [] },
      agents: { ...this.#tasks, problem: this.#agents.problem, box: this.#agents.box },
      accept: {
        code: code.isAutoMode ? 'autoMode' : accept,
        agents: this.#agents.isAutoMode ? 'autoMode' : accept,
        offersAutoMode: this.#tools.autoMode.isOffered,
      },
      skills: [...skills],
      reveal: this.#reveal,
    };
  }

  /** Every task, and how each is doing. The Agents tab and the number on the icon both come from this. */
  get #tasks(): Omit<AgentsView, 'problem' | 'box'> {
    return tasksOf({ sessions: this.#tabs.code.control.sessions, asking: this.#tools.approvals.conversations, stopping: this.#agents.stopping });
  }

  /** Keeps the number on the icon right, and has VS Code tell about a question that the panel doesn't show. */
  #checkWaiting(): void {
    const { needsYou } = this.#tasks;
    if (needsYou !== this.#waiting) {
      this.#waiting = needsYou;
      this.#options.showWaiting(needsYou);
    }
    const approvals = this.#tools.approvals;
    const open = approvals.conversations.flatMap((conversation) => approvals.of(conversation) ?? []);
    for (const [id, timer] of this.#noticed) {
      if (open.some((question) => question.id === id)) continue;
      clearTimeout(timer);
      this.#noticed.delete(id);
    }
    for (const { id, conversation } of open) {
      if (this.#noticed.has(id)) continue;
      const timer = setTimeout(() => {
        if (approvals.find(id) !== null && this.#seeing !== id) this.#options.tellWaiting(conversation);
      }, NOTICE_AFTER_MS);
      this.#noticed.set(id, timer);
    }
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

  #post(): void {
    this.#checkWaiting();
    const agents = { draft: this.#isAgentsDraftChanged ? this.#agents.draft : null };
    this.#isAgentsDraftChanged = false;
    const state = this.#state();
    this.#noteProblems(state);
    this.#options.post({ type: 'state', state, changes: { chat: takeChanges(this.#tabs.chat), code: takeChanges(this.#tabs.code), agents } });
  }
}

/** What the panel hasn't been told yet. After this it has. */
function takeChanges(tab: Tab): Changes {
  const { control, changedFrom: from, isDraftChanged } = tab;
  tab.changedFrom = null;
  tab.isDraftChanged = false;
  const loaded = control.entries;
  return {
    entries: from !== null && loaded ? { conversationId: loaded.conversationId, from, entries: loaded.entries.slice(from) } : null,
    draft: isDraftChanged ? control.draft : null,
  };
}

/** Lines of an app that ended by itself, for its card. */
const LAST_OUTPUT = 2_000;

function viewOf({ id, command, status, address, code, output }: App): AppView {
  return { id, command, status, address, code, output: status === 'ended' ? output.read(LAST_OUTPUT).text : null };
}
