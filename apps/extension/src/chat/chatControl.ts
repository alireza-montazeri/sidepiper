import {
  MAX_SESSION_BYTES,
  SessionAnswerSchema,
  SessionHistorySchema,
  type HistoryItem,
  type ProjectId,
  type ServerEvent,
  type SessionSummary,
} from '@sidepiper/protocol';
import { RefusedError } from '../connection/answers';
import { UnansweredError, type Request } from '../connection/connection';
import { ProblemError, type Problem } from '../connection/problems';
import type { ChatView, SendView } from '../panel/messages';

/** The conversation used last in a folder, and the server that has it. */
export interface LastConversation {
  readonly server: string;
  readonly id: string;
}

/** Keeps the last conversation between starts of VS Code. Each folder has its own. */
export interface ConversationMemory {
  load(): LastConversation | null;
  save(last: LastConversation | null): void;
}

export interface ChatControlOptions {
  readonly project: ProjectId;
  readonly memory: ConversationMemory;
  /** Throws a ProblemError. */
  readonly request: <Answer>(request: Request<Answer>) => Promise<Answer>;
  /** Something that the panel shows is different now. */
  readonly onChange: () => void;
  /** The finished entries of the open conversation changed, from this position on. */
  readonly onEntries: (from: number) => void;
}

/** The events that change what a conversation shows, in the order of their revision numbers. */
type Change = Extract<ServerEvent, { type: 'session' | 'delta' | 'item' }>;

/** A conversation may go past its limit by the reply that crosses it. */
const MAX_HISTORY_LENGTH = 2 * MAX_SESSION_BYTES;

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 30_000;

const LOAD_FAILED: Problem = {
  summary: "SidePiper couldn't load all of this conversation.",
  nextStep: 'It tries again by itself. Until then, some of the newest text may be missing.',
  field: null,
};

const GONE: Problem = {
  summary: 'This conversation is no longer on the server. It may have been deleted in another window.',
  nextStep: 'Write a message to start a new one.',
  field: null,
};

/** Next to GONE, which says why. */
const SENT_TO_GONE: Problem = {
  summary: "Your message wasn't sent.",
  nextStep: 'Send it again to start a new conversation.',
  field: null,
};

const NOT_SENT: Problem = {
  summary: "Your message didn't reach the server.",
  nextStep: 'Send it again.',
  field: null,
};

interface Shown {
  readonly id: string;
  status: SessionSummary['status'];
  entries: HistoryItem[];
  partial: string;
  /** The last event that is part of what is shown. Null until the first load. */
  rev: number | null;
  /** Events that arrived while the history was loading, oldest first. Null while no load is waiting. */
  waiting: Change[] | null;
  /** Only the newest load counts. */
  latestLoad: number;
}

interface Sending {
  /** Given by the panel. */
  readonly id: string;
  readonly text: string;
  /** How many entries were shown when it was sent. The message can only be after them. */
  readonly after: number;
  /** "unsure" means that no answer came, so only the history can tell whether it arrived. */
  status: 'sending' | 'unsure' | 'accepted' | 'failed';
  problem: Problem;
}

/**
 * Keeps the conversation that the Chat tab shows, and joins its saved history with the events that follow. Everything
 * the panel shows comes from here, because VS Code throws the panel away whenever it is hidden or moved.
 */
export class ChatControl {
  readonly #options: ChatControlOptions;
  /** The server whose conversations these are. */
  #server: string | null = null;
  #isConnected = false;
  #shown: Shown | null = null;
  #notice: Problem | null = null;
  #sending: Sending | null = null;
  #isStopping = false;
  #retry: NodeJS.Timeout | undefined;
  #retryWait = FIRST_RETRY_MS;

  constructor(options: ChatControlOptions) {
    this.#options = options;
  }

  get view(): ChatView {
    const shown = this.#shown;
    return {
      conversation: shown && { id: shown.id, status: shown.status, partial: shown.partial, isLoaded: shown.rev !== null },
      notice: this.#notice,
      send: this.#sending && sendView(this.#sending),
      isStopping: this.#isStopping,
    };
  }

  /** Null until the open conversation has been loaded. */
  get entries(): { readonly conversationId: string; readonly entries: readonly HistoryItem[] } | null {
    const shown = this.#shown;
    return shown && shown.rev !== null ? { conversationId: shown.id, entries: shown.entries } : null;
  }

  /** Call after every change of the connection. Another server has other conversations. */
  useServer(address: string | null, isConnected: boolean): void {
    this.#isConnected = isConnected;
    if (!isConnected) clearTimeout(this.#retry);
    if (address === this.#server) return;
    this.#server = address;
    this.#close();
    this.#sending = null;
    this.#notice = null;
    this.#options.onChange();
  }

  /** No server is saved any more, so nothing is kept for it. */
  forget(): void {
    this.#options.memory.save(null);
  }

  onEvent(event: ServerEvent): void {
    if (event.type === 'hello') {
      this.#onHello(event.sessions);
      return;
    }
    const shown = this.#shown;
    if (event.sessionId !== shown?.id) return;
    if (event.type === 'session_deleted') this.#onGone(shown);
    else this.#receive(shown, event);
  }

  async send(id: string, text: string): Promise<void> {
    if (this.#sending?.status === 'sending' || this.#sending?.status === 'unsure' || text.trim() === '') return;
    const { project, request } = this.#options;
    let shown = this.#shown;
    const sending: Sending = { id, text, after: shown?.entries.length ?? 0, status: 'sending', problem: NOT_SENT };
    this.#sending = sending;
    this.#notice = null;
    this.#options.onChange();
    try {
      if (!shown) {
        const { session } = await request({ method: 'POST', path: '/v1/sessions', body: { project, mode: 'chat' }, answer: SessionAnswerSchema });
        if (sending !== this.#sending) return;
        shown = this.#open(session.id);
      }
      await request({ method: 'POST', path: `/v1/sessions/${shown.id}/messages?project=${project}`, body: { text }, answer: SessionAnswerSchema });
      if (sending !== this.#sending) return;
      sending.status = 'accepted';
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

  async stop(): Promise<void> {
    const shown = this.#shown;
    if (shown?.status !== 'working' || this.#isStopping) return;
    this.#isStopping = true;
    this.#options.onChange();
    try {
      await this.#options.request({ method: 'POST', path: `/v1/sessions/${shown.id}/stop?project=${this.#options.project}`, answer: SessionAnswerSchema });
    } catch (error) {
      if (shown !== this.#shown) return;
      this.#isStopping = false;
      this.#notice = { summary: "SidePiper couldn't stop Claude.", nextStep: `${problemOf(error).summary} Press Stop again.`, field: null };
      this.#options.onChange();
    }
  }

  /** The conversation that was open goes on by itself on the server. */
  startNew(): void {
    if (this.#sending?.status === 'sending' || this.#sending?.status === 'unsure') return;
    this.#forgetIfLast(this.#shown?.id);
    this.#close();
    this.#notice = null;
    this.#options.onChange();
  }

  close(): void {
    clearTimeout(this.#retry);
  }

  #onHello(sessions: readonly SessionSummary[]): void {
    const exists = (id: string) => sessions.some((session) => session.id === id);
    const shown = this.#shown;
    if (shown) {
      // A connection was lost, so events may have been missed.
      if (exists(shown.id)) void this.#load(shown);
      else this.#onGone(shown);
      return;
    }
    const last = this.#options.memory.load();
    if (!last) return;
    if (last.server === this.#server && exists(last.id)) this.#open(last.id);
    else this.#options.memory.save(null);
  }

  #open(id: string): Shown {
    this.#close();
    const shown: Shown = { id, status: 'idle', entries: [], partial: '', rev: null, waiting: null, latestLoad: 0 };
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
    shown.waiting ??= [];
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
      Object.assign(shown, { entries: history.history, partial: history.partial, rev: history.rev, status: history.session.status, waiting: null });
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
      shown.waiting.push(change);
      return;
    }
    // Only before the first load, and then events are waiting.
    if (shown.rev === null || change.rev <= shown.rev) return;
    if (change.rev > shown.rev + 1 || (change.type === 'item' && change.index > shown.entries.length)) {
      // Something was missed. Only the history can tell what.
      shown.waiting = [change];
      void this.#load(shown);
      return;
    }
    shown.rev = change.rev;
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
        if (shown.status === 'idle') this.#isStopping = false;
        break;
    }
    this.#options.onChange();
  }

  /** A message that got no answer has arrived if the history has it. Only a whole history can say that it hasn't. */
  #settleSending({ isFinal }: { readonly isFinal: boolean }): void {
    const sending = this.#sending;
    const shown = this.#shown;
    if (sending?.status !== 'unsure' || !shown) return;
    const hasArrived = shown.entries.slice(sending.after).some(({ kind, text }) => kind === 'user' && text === sending.text);
    if (hasArrived) sending.status = 'accepted';
    else if (isFinal) sending.status = 'failed';
  }

  #onGone(shown: Shown): void {
    if (shown !== this.#shown) return;
    this.#close();
    this.#forgetIfLast(shown.id);
    this.#notice = GONE;
    this.#options.onChange();
  }

  #remember(id: string): void {
    if (this.#server !== null) this.#options.memory.save({ server: this.#server, id });
  }

  #forgetIfLast(id: string | undefined): void {
    if (id !== undefined && this.#options.memory.load()?.id === id) this.#options.memory.save(null);
  }
}

function sendView({ id, status, problem }: Sending): SendView {
  if (status === 'failed') return { id, status, problem };
  return { id, status: status === 'unsure' ? 'sending' : status };
}

function problemOf(error: unknown): Problem {
  if (error instanceof ProblemError) return error.problem;
  return { summary: 'Something went wrong inside SidePiper.', nextStep: 'Try again. If it keeps happening, reload the window.', field: null };
}
