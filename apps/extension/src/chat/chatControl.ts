import {
  MAX_REQUEST_BYTES,
  MAX_SESSION_BYTES,
  PictureAnswerSchema,
  pictureTypeOf,
  SessionAnswerSchema,
  SessionHistorySchema,
  type Attached,
  type Attachment,
  type HistoryItem,
  type ProjectEnvironment,
  type ProjectId,
  type Retry,
  type ServerEvent,
  type SessionSummary,
  type Skill,
} from '@sidepiper/protocol';
import * as z from 'zod';
import { RefusedError } from '../connection/answers';
import { UnansweredError, type Request } from '../connection/connection';
import type { Offer } from '../connection/offer';
import { ProblemError, type Problem } from '../connection/problems';
import type { ChatView, DraftView, ListedConversation, PictureView, SendView } from '../panel/messages';
import { visible } from '../text/visible';
import type { AutoMode } from '../workspace/autoMode';
import type { OpenRequests } from '../workspace/openRequests';
import { Choices, type LastChoice } from './choices';
import { Drafts, NEW, type Chosen, type Kept, type SavedDrafts } from './drafts';
import { skillStartedBy } from './skills';

/** The conversation used last in a folder, and the server that has it. */
export interface LastConversation {
  readonly server: string;
  readonly id: string;
}

/** What kind of conversation a tab has. Claude is told about the user's computer in Code mode. */
export type ConversationKind = { readonly mode: 'chat' } | { readonly mode: 'code'; readonly env: ProjectEnvironment };

/** Keeps the last conversation of a tab between starts of VS Code. Each folder has its own. */
export interface ConversationMemory {
  load(): LastConversation | null;
  save(last: LastConversation | null): void;
}

export interface ChatControlOptions {
  readonly project: ProjectId;
  readonly kind: ConversationKind;
  readonly memory: ConversationMemory;
  readonly drafts: Kept<SavedDrafts>;
  /** Told what the user asks for, because that lets Claude use the project. Null in Chat, where Claude never may. */
  readonly openRequests: OpenRequests | null;
  /** Null in Chat, for the same reason. */
  readonly autoMode: AutoMode | null;
  readonly lastChoice: LastChoice;
  /** Throws a ProblemError. */
  readonly request: <Answer>(request: Request<Answer>) => Promise<Answer>;
  /** Something that the panel shows is different now. */
  readonly onChange: () => void;
  /** The finished entries of the open conversation changed, from this position on. */
  readonly onEntries: (from: number) => void;
  /** The extension changed the draft of the open conversation, or another conversation opened with its own. */
  readonly onDraft: () => void;
  /** The answer to loadPicture. */
  readonly onPicture: (conversationId: string, id: string, picture: PictureView | null) => void;
}

/** The events that change what a conversation shows, in the order of their revision numbers. */
type Change = Extract<ServerEvent, { type: 'session' | 'delta' | 'item' }>;

/**
 * A conversation may go past its limit by the reply that crosses it. Counts what is loaded, and what the open conversation
 * holds while events change it: its entries as JSON and the text being written. Past it, an event is left out as one that
 * breaks a rule, because a server that sends a reply without end would otherwise fill VS Code's memory and hold it up.
 */
const MAX_HISTORY_LENGTH = 2 * MAX_SESSION_BYTES;

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 30_000;

const LOAD_FAILED: Problem = {
  summary: "SidePiper couldn't load all of this conversation.",
  nextStep: 'It tries again by itself. Until then, some of the newest text may be missing.',
  field: null,
  actor: 'nobody',
  kind: 'loadFailed',
};

const GONE: Problem = {
  summary: 'This conversation is no longer on the server. It may have been deleted in another window.',
  nextStep: 'Write a message to start a new one.',
  field: null,
  actor: 'user',
  kind: 'gone',
};

/** Next to GONE, which says why. */
const SENT_TO_GONE: Problem = {
  summary: "Your message wasn't sent.",
  nextStep: 'Send it again to start a new conversation.',
  field: null,
  actor: 'user',
  kind: 'sentToGone',
};

const NOT_SENT: Problem = {
  summary: "Your message didn't reach the server.",
  nextStep: 'Send it again.',
  field: null,
  actor: 'user',
  kind: 'notSent',
};

interface Shown {
  readonly id: string;
  /** Opened by itself as VS Code started. It isn't loaded until the server has said that it still has it. */
  isRestoring: boolean;
  status: SessionSummary['status'];
  /** While Claude tries to reach Anthropic again. */
  retry: Retry | null;
  entries: HistoryItem[];
  partial: string;
  /** Of the entries as JSON, and the text being written. */
  length: number;
  /** The last event that is part of what is shown. Null until the first load. */
  rev: number | null;
  /** Events that arrived while the history was loading, oldest first. Null while no load is waiting. */
  waiting: Change[] | null;
  /** Of the events that wait, as JSON. */
  waitingLength: number;
  /** Only the newest load counts. */
  latestLoad: number;
}

interface Sending {
  /** Given by the panel. */
  readonly id: string;
  readonly text: string;
  readonly files: readonly Attachment[];
  /** How many entries were shown when it was sent. The message can only be after them. */
  readonly after: number;
  /** "unsure" means that no answer came, so only the history can tell whether it arrived. */
  status: 'sending' | 'unsure' | 'accepted' | 'failed';
  problem: Problem;
}

/**
 * Keeps the conversation that the Chat or the Code tab shows, and joins its saved history with the events that follow. Everything
 * the panel shows comes from here, because VS Code throws the panel away whenever it is hidden or moved.
 */
export class ChatControl {
  readonly #options: ChatControlOptions;
  readonly #drafts: Drafts;
  readonly #choices: Choices;
  /** What a message here can start with "/". */
  #skills: readonly Skill[] = [];
  /** The server whose conversations these are. */
  #server: string | null = null;
  #isConnected = false;
  /** Every conversation of this project and this tab. Null until the server has said which there are. */
  #listed: Map<string, SessionSummary> | null = null;
  #shown: Shown | null = null;
  #notice: Problem | null = null;
  #sending: Sending | null = null;
  #isStopping = false;
  /** Deleted here, so nobody needs to be told that they are gone. */
  readonly #deleting = new Set<string>();
  #retry: NodeJS.Timeout | undefined;
  #retryWait = FIRST_RETRY_MS;

  constructor(options: ChatControlOptions) {
    this.#options = options;
    this.#drafts = new Drafts(options.drafts);
    this.#choices = new Choices(this.#drafts, options.lastChoice);
  }

  get view(): ChatView {
    const shown = this.#shown;
    return {
      conversation: shown && { id: shown.id, status: shown.status, retry: shown.retry, partial: shown.partial, isLoaded: shown.rev !== null },
      notice: this.#notice,
      send: this.#sending && sendView(this.#sending),
      isStopping: this.#isStopping,
      conversations: this.#listed && listed(this.#listed),
      choice: this.#choices.view(this.#key, this.#listed?.get(this.#key)),
    };
  }

  /** The unsent message of the open conversation. */
  get draft(): DraftView {
    return this.#drafts.view(this.#key);
  }

  get #key(): string {
    return this.#shown?.id ?? NEW;
  }

  /** Null if the server hasn't listed it. */
  find(id: string): SessionSummary | null {
    return this.#listed?.get(id) ?? null;
  }

  /** A conversation of this tab that started elsewhere in this window. News of it that came already is kept if it is newer. */
  learn(session: SessionSummary): void {
    const known = this.#listed?.get(session.id);
    if (!this.#listed || !this.#isOfThisTab(session) || (known && known.updated > session.updated)) return;
    this.#listed.set(session.id, session);
    this.#options.onChange();
  }

  /** Every conversation of this tab, also those in which nothing was sent. Null until the server has said which there are. */
  get sessions(): SessionSummary[] | null {
    return this.#listed && [...this.#listed.values()];
  }

  /** Null until the open conversation has been loaded. */
  get entries(): { readonly conversationId: string; readonly entries: readonly HistoryItem[] } | null {
    const shown = this.#shown;
    return shown && shown.rev !== null ? { conversationId: shown.id, entries: shown.entries } : null;
  }

  /** Call after every change of the connection. Another server has other conversations. */
  useServer(address: string | null, isConnected: boolean, offer: Offer): void {
    this.#isConnected = isConnected;
    this.#choices.useOffer(offer);
    // In a chat, Claude has nothing to use them on.
    this.#skills = this.#options.kind.mode === 'code' ? (offer.skills ?? []) : [];
    if (!isConnected) clearTimeout(this.#retry);
    if (address === this.#server) return;
    this.#server = address;
    this.#close();
    this.#sending = null;
    this.#notice = null;
    this.#listed = null;
    this.#restore();
    this.#options.onDraft();
    this.#options.onChange();
  }

  /** No server is saved any more, so nothing is kept for it. */
  forget(): void {
    this.#options.memory.save(null);
    this.#drafts.keepOnly(new Set());
  }

  onEvent(event: ServerEvent): void {
    // Not about what a conversation shows. The window's tools carry them out.
    if (event.type === 'tool_call' || event.type === 'tool_cancel') return;
    if (event.type === 'hello') {
      this.#onHello(event.sessions);
      return;
    }
    if (event.type === 'session') {
      if (!this.#isOfThisTab(event.session)) return;
      this.#listed?.set(event.sessionId, event.session);
    }
    const shown = this.#shown;
    if (event.type === 'session_deleted') {
      this.#listed?.delete(event.sessionId);
      if (event.sessionId === shown?.id && !this.#deleting.has(shown.id)) this.#onGone(shown);
      else this.#onDeleted(event.sessionId);
      return;
    }
    if (event.sessionId === shown?.id) this.#receive(shown, event);
    // The list shows every conversation.
    else if (event.type === 'session') this.#options.onChange();
  }

  /** What the panel says is typed now. */
  type(key: string, text: string): void {
    if (!this.#isSending) this.#drafts.type(key, text);
  }

  /** Not while a message is on its way, because what is attached then goes with it. */
  attach(key: string, files: readonly Attachment[]): void {
    if (this.#isSending && key === this.#key) return;
    this.#drafts.attach(key, files);
    if (key === this.#key) this.#options.onDraft();
  }

  detach(key: string, id: string): void {
    if (this.#isSending && key === this.#key) return;
    this.#drafts.detach(key, id);
    if (key === this.#key) this.#options.onDraft();
  }

  /** Counts from the next message of that conversation. */
  choose(key: string, chosen: Chosen): void {
    const session = this.#listed?.get(key);
    // It may have been deleted while the user was asked about the choice.
    if (key !== NEW && !session) return;
    this.#choices.choose(key, session, chosen);
    this.#options.onChange();
  }

  /** Whether the next message of the open conversation goes in Auto mode. */
  get isAutoMode(): boolean {
    return this.#options.autoMode?.isOn(this.#shown?.id ?? 'new in Code') === true;
  }

  /** Turning it on counts from the next message of that conversation, turning it off at once. */
  useAutoMode(key: string, isOn: boolean): void {
    // The user said yes for the conversation they saw.
    if (isOn && key !== this.#key) return;
    this.#options.autoMode?.turn(key === NEW ? 'new in Code' : key, isOn);
    this.#options.onChange();
  }

  /** The key says which conversation the panel showed. A message for one that isn't open any more stays where it is. */
  async send(id: string, key: string, text: string): Promise<void> {
    const files = this.#drafts.filesOf(key);
    if (this.#isSending || key !== this.#key || (text.trim() === '' && files.length === 0)) return;
    const { project, request } = this.#options;
    this.#drafts.type(key, text);
    const chosen = this.#choices.forNext(key, this.#listed?.get(key));
    let shown = this.#shown;
    const sending: Sending = { id, text, files, after: shown?.entries.length ?? 0, status: 'sending', problem: NOT_SENT };
    this.#sending = sending;
    this.#notice = null;
    this.#options.onChange();
    try {
      if (!shown) {
        const { session } = await request({
          method: 'POST',
          path: '/v1/sessions',
          body: { project, ...this.#options.kind, ...chosen },
          answer: SessionAnswerSchema,
        });
        if (sending !== this.#sending) return;
        this.#listed?.set(session.id, session);
        shown = this.#open(session.id);
        this.#drafts.move(NEW, session.id);
        this.#options.autoMode?.move('new in Code', session.id);
        this.#options.onDraft();
      }
      const changed = this.#choices.changesTo(this.#listed?.get(shown.id), chosen);
      const skill = skillStartedBy(text, this.#skills);
      const asked = this.#options.openRequests?.begin(shown.id);
      const { session } = await request({
        method: 'POST',
        path: `/v1/sessions/${shown.id}/messages?project=${project}`,
        body: { text, ...(files.length > 0 && { attachments: files }), ...changed, ...(skill && { skill: skill.name }), ...(this.#options.autoMode?.isOn(shown.id) && { autoMode: true }) },
        answer: SessionAnswerSchema,
      }).catch((error: unknown) => {
        if (error instanceof RefusedError) asked?.refused();
        throw error;
      });
      asked?.arrived(session);
      if (sending !== this.#sending) return;
      // Before the event about it, so that the model it now has shows at once.
      this.#listed?.set(session.id, session);
      this.#accept(sending, shown);
    } catch (error) {
      if (sending !== this.#sending) return;
      if (error instanceof UnansweredError && shown === this.#shown && shown) {
        sending.status = 'unsure';
        void this.#load(shown);
      } else if (error instanceof RefusedError && error.status === 404 && shown) {
        // Otherwise each message after it would go to the same missing conversation.
        this.#onGone(shown);
        sending.status = 'failed';
        sending.problem = SENT_TO_GONE;
      } else {
        sending.status = 'failed';
        sending.problem = problemOf(error);
      }
    }
    this.#options.onChange();
  }

  /**
   * Only a picture of the open conversation, by an ID from its history, and only one that is the kind of picture it
   * should be. The panel is told when that fails too, so that it shows the picture's name instead.
   */
  async loadPicture(conversationId: string, id: string): Promise<void> {
    const shown = this.#shown;
    const attached = shown?.id === conversationId ? findPicture(shown.entries, id) : undefined;
    let picture: PictureView | null = null;
    if (attached) {
      try {
        const answer = await this.#options.request({
          method: 'GET',
          path: `/v1/sessions/${conversationId}/pictures/${attached.id}?project=${this.#options.project}`,
          answer: PictureAnswerSchema,
          maxLength: MAX_REQUEST_BYTES,
        });
        const bytes = Buffer.from(answer.data, 'base64');
        if (answer.type === attached.type && pictureTypeOf(bytes) === attached.type) picture = { type: attached.type, data: bytes.toString('base64') };
      } catch {
        // Its name shows instead.
      }
    }
    this.#options.onPicture(conversationId, id, picture);
  }

  async stop(): Promise<void> {
    const shown = this.#shown;
    if (shown?.status !== 'working' || this.#isStopping) return;
    this.#isStopping = true;
    // At once, and whatever becomes of the request: the user wants nothing more from Claude now.
    this.#options.openRequests?.end(shown.id);
    this.#options.onChange();
    try {
      await this.#options.request({ method: 'POST', path: `/v1/sessions/${shown.id}/stop?project=${this.#options.project}`, answer: SessionAnswerSchema });
    } catch (error) {
      if (shown !== this.#shown) return;
      this.#isStopping = false;
      this.#notice = { summary: "SidePiper couldn't stop Claude.", nextStep: `${problemOf(error).summary} Press Stop again.`, field: null, actor: 'user', kind: 'notStopped' };
      this.#options.onChange();
    }
  }

  /** The conversation that was open goes on by itself on the server, and the list leads back to it. */
  startNew(): void {
    if (this.#isSending || !this.#shown) return;
    this.#forgetIfLast(this.#shown.id);
    this.#close();
    this.#sending = null;
    this.#notice = null;
    this.#options.onDraft();
    this.#options.onChange();
  }

  /** Not while a message is on its way, because only the conversation it goes to can show what became of it. */
  openListed(id: string): void {
    if (this.#isSending || this.#shown?.id === id || !this.#listed?.has(id)) return;
    this.#sending = null;
    this.#notice = null;
    this.#open(id);
    this.#options.onDraft();
  }

  /** Settles with whether it is deleted. If not, the user has been told why. */
  async delete(id: string): Promise<boolean> {
    const listed = this.#listed?.get(id);
    if (!listed || this.#deleting.has(id)) return false;
    this.#deleting.add(id);
    try {
      await this.#options.request({ method: 'DELETE', path: `/v1/sessions/${id}?project=${this.#options.project}`, answer: z.object({}) });
      this.#onDeleted(id);
      return true;
    } catch (error) {
      if (error instanceof RefusedError && error.status === 404) {
        this.#onDeleted(id);
        return true;
      }
      const title = listed.title === '' ? 'this conversation' : `"${visible(listed.title)}"`;
      this.#notice = { summary: `SidePiper couldn't delete ${title}.`, nextStep: `${problemOf(error).summary} Try again.`, field: null, actor: 'user', kind: 'notDeleted' };
      this.#options.onChange();
      return false;
    } finally {
      this.#deleting.delete(id);
    }
  }

  close(): void {
    clearTimeout(this.#retry);
    this.#drafts.close();
  }

  get #isSending(): boolean {
    return this.#sending?.status === 'sending' || this.#sending?.status === 'unsure';
  }

  /** Shows the conversation used last at once, so that nothing else shows first. It loads once the server has it. */
  #restore(): void {
    const last = this.#options.memory.load();
    if (!last || this.#server === null) return;
    if (last.server !== this.#server) {
      this.#options.memory.save(null);
      return;
    }
    this.#shown = { ...unloaded(last.id), isRestoring: true };
  }

  #onHello(sessions: readonly SessionSummary[]): void {
    this.#listed = new Map(sessions.filter((session) => this.#isOfThisTab(session)).map((session) => [session.id, session]));
    const shown = this.#shown;
    if (shown && this.#listed.has(shown.id)) {
      shown.isRestoring = false;
      // A connection was lost, so events may have been missed.
      void this.#load(shown);
    } else if (shown?.isRestoring) {
      // Deleted while VS Code was closed. Nobody needs to be told.
      this.#close();
      this.#options.memory.save(null);
      this.#drafts.move(shown.id, NEW);
      this.#options.onDraft();
    } else if (shown) {
      this.#onGone(shown);
    }
    this.#drafts.keepOnly(new Set(this.#listed.keys()));
    this.#options.onChange();
  }

  #isOfThisTab({ mode }: SessionSummary): boolean {
    return mode === this.#options.kind.mode;
  }

  #open(id: string): Shown {
    this.#close();
    const shown = unloaded(id);
    this.#shown = shown;
    this.#remember(id);
    void this.#load(shown);
    this.#options.onChange();
    return shown;
  }

  #close(): void {
    clearTimeout(this.#retry);
    this.#shown = null;
    this.#isStopping = false;
  }

  /** What is shown stays until the history has arrived. Events that arrive meanwhile wait, and nothing is lost. */
  async #load(shown: Shown): Promise<void> {
    const attempt = ++shown.latestLoad;
    if (!shown.waiting) {
      shown.waiting = [];
      shown.waitingLength = 0;
    }
    clearTimeout(this.#retry);
    try {
      const history = await this.#options.request({
        method: 'GET',
        path: `/v1/sessions/${shown.id}?project=${this.#options.project}`,
        answer: SessionHistorySchema,
        maxLength: MAX_HISTORY_LENGTH,
      });
      if (shown !== this.#shown || attempt !== shown.latestLoad) return;
      const { waiting } = shown;
      const { status, retry = null } = history.session;
      const length = history.history.reduce((sum, item) => sum + lengthOf(item), history.partial.length);
      Object.assign(shown, { entries: history.history, partial: history.partial, length, rev: history.rev, status, retry, waiting: null, waitingLength: 0 });
      this.#retryWait = FIRST_RETRY_MS;
      if (this.#notice === LOAD_FAILED) this.#notice = null;
      this.#options.onEntries(0);
      for (const change of waiting) this.#receive(shown, change);
      if (shown.status === 'idle') this.#isStopping = false;
      this.#settleSending({ isFinal: true });
    } catch (error) {
      if (shown !== this.#shown || attempt !== shown.latestLoad) return;
      if (error instanceof RefusedError && error.status === 404) {
        this.#onGone(shown);
        return;
      }
      // While the connection is down, the next "hello" loads it again.
      if (this.#isConnected) {
        this.#notice = LOAD_FAILED;
        this.#retry = setTimeout(() => void this.#load(shown), this.#retryWait);
        this.#retryWait = Math.min(this.#retryWait * 2, LONGEST_RETRY_MS);
      }
    }
    this.#options.onChange();
  }

  #receive(shown: Shown, change: Change): void {
    if (shown.waiting) {
      this.#wait(shown, change);
      return;
    }
    // Only before the first load, and then events are waiting.
    if (shown.rev === null || change.rev <= shown.rev) return;
    if (change.rev > shown.rev + 1 || (change.type === 'item' && change.index > shown.entries.length)) {
      // Something was missed. Only the history can tell what.
      shown.waiting = [];
      shown.waitingLength = 0;
      this.#wait(shown, change);
      void this.#load(shown);
      return;
    }
    const length = lengthAfter(shown, change);
    // Left out as if it had never come, so the next event is a jump, and the history is loaded again.
    if (length > MAX_HISTORY_LENGTH) return;
    shown.rev = change.rev;
    shown.length = length;
    switch (change.type) {
      case 'delta':
        shown.partial = change.startsOver ? change.text : shown.partial + change.text;
        break;
      case 'item':
        shown.entries[change.index] = change.item;
        if (change.item.kind === 'assistant') shown.partial = '';
        this.#options.onEntries(change.index);
        this.#settleSending({ isFinal: false });
        break;
      case 'session':
        shown.status = change.session.status;
        shown.retry = change.session.retry ?? null;
        if (shown.status === 'idle') this.#isStopping = false;
        break;
    }
    this.#options.onChange();
  }

  /** Events that wait for a load have the same limit as what is shown. One that goes past it is left out. */
  #wait(shown: Shown, change: Change): void {
    const length = JSON.stringify(change).length;
    if (shown.waitingLength + length > MAX_HISTORY_LENGTH) return;
    shown.waitingLength += length;
    shown.waiting?.push(change);
  }

  /** A message that got no answer has arrived if the history has it. Only a whole history can say that it hasn't. */
  #settleSending({ isFinal }: { readonly isFinal: boolean }): void {
    const sending = this.#sending;
    const shown = this.#shown;
    if (sending?.status !== 'unsure' || !shown) return;
    const names = sending.files.map(({ name }) => name).join('\n');
    const hasArrived = shown.entries
      .slice(sending.after)
      .some((item) => item.kind === 'user' && item.text === sending.text && (item.attachments ?? []).map(({ name }) => name).join('\n') === names);
    if (hasArrived) this.#accept(sending, shown);
    else if (isFinal) sending.status = 'failed';
  }

  /** The message has left the box. */
  #accept(sending: Sending, shown: Shown): void {
    sending.status = 'accepted';
    this.#drafts.sent(shown.id);
    if (shown === this.#shown) this.#options.onDraft();
  }

  /** Deleted elsewhere. What was typed for it stays, for a new conversation. */
  #onGone(shown: Shown): void {
    if (shown !== this.#shown) return;
    this.#close();
    this.#forgetIfLast(shown.id);
    this.#drafts.move(shown.id, NEW);
    this.#notice = GONE;
    this.#options.onDraft();
    this.#options.onChange();
  }

  /** Deleted here, or it was never open. What was typed for it goes with it. */
  #onDeleted(id: string): void {
    this.#listed?.delete(id);
    this.#drafts.drop(id);
    this.#options.openRequests?.end(id);
    if (this.#shown?.id === id) {
      this.#close();
      this.#forgetIfLast(id);
      // A message on its way to it can't arrive any more, and its outcome would show in the next conversation.
      this.#sending = null;
      this.#options.onDraft();
    }
    this.#options.onChange();
  }

  #remember(id: string): void {
    if (this.#server !== null) this.#options.memory.save({ server: this.#server, id });
  }

  #forgetIfLast(id: string | undefined): void {
    if (id !== undefined && this.#options.memory.load()?.id === id) this.#options.memory.save(null);
  }
}

function unloaded(id: string): Shown {
  return { id, isRestoring: false, status: 'idle', retry: null, entries: [], partial: '', length: 0, rev: null, waiting: null, waitingLength: 0, latestLoad: 0 };
}

function lengthOf(item: HistoryItem): number {
  return JSON.stringify(item).length;
}

/** What the open conversation would hold with this change. */
function lengthAfter({ length, partial, entries }: Shown, change: Change): number {
  switch (change.type) {
    case 'delta':
      return change.startsOver ? length - partial.length + change.text.length : length + change.text.length;
    case 'item': {
      const replaced = entries[change.index];
      const written = change.item.kind === 'assistant' ? partial.length : 0;
      return length - (replaced ? lengthOf(replaced) : 0) - written + lengthOf(change.item);
    }
    case 'session':
      return length;
  }
}

/** Those in which nothing was sent are left out: they have nothing to show. */
function listed(conversations: ReadonlyMap<string, SessionSummary>): ListedConversation[] {
  return [...conversations.values()]
    .filter(({ status, lastRequest }) => status === 'working' || lastRequest !== 'none')
    .sort((one, other) => other.updated - one.updated)
    .map(({ id, title, updated, status, lastRequest }) => ({ id, title, updated, status, lastRequest }));
}

function sendView({ id, status, problem }: Sending): SendView {
  if (status === 'failed') return { id, status, problem };
  return { id, status: status === 'unsure' ? 'sending' : status };
}

function problemOf(error: unknown): Problem {
  if (error instanceof ProblemError) return error.problem;
  return { summary: 'Something went wrong inside SidePiper.', nextStep: 'Try again. If it keeps happening, reload the window.', field: null, actor: 'user', kind: 'inside' };
}

function findPicture(entries: readonly HistoryItem[], id: string): Extract<Attached, { kind: 'picture' }> | undefined {
  for (const item of entries) {
    const found = item.kind === 'user' ? item.attachments?.find((attached) => attached.kind === 'picture' && attached.id === id) : undefined;
    if (found?.kind === 'picture') return found;
  }
  return undefined;
}
