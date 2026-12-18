import {
  MAX_SESSION_BYTES,
  SessionHistorySchema,
  type HistoryItem,
  type ProjectId,
  type ServerEvent,
  type SessionSummary,
} from '@sidepiper/protocol';
import type { Request } from '../connection/connection';
import type { Problem } from '../connection/problems';
import type { ChatView } from '../panel/messages';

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

/** A conversation may go past its limit by the reply that crosses it. */
const MAX_HISTORY_LENGTH = 2 * MAX_SESSION_BYTES;

interface Shown {
  readonly id: string;
  status: SessionSummary['status'];
  entries: HistoryItem[];
  partial: string;
  /** The last event that is part of what is shown. Null until the first load. */
  rev: number | null;
}

/**
 * Keeps the conversation that the Chat tab shows, and joins its saved history with the events that follow. Everything
 * the panel shows comes from here, because VS Code throws the panel away whenever it is hidden or moved.
 */
export class ChatControl {
  readonly #options: ChatControlOptions;
  /** The server whose conversations these are. */
  #server: string | null = null;
  #shown: Shown | null = null;
  #notice: Problem | null = null;

  constructor(options: ChatControlOptions) {
    this.#options = options;
  }

  get view(): ChatView {
    const shown = this.#shown;
    return {
      conversation: shown && { id: shown.id, status: shown.status, partial: shown.partial, isLoaded: shown.rev !== null },
      notice: this.#notice,
      send: null,
      isStopping: false,
    };
  }

  /** Null until the open conversation has been loaded. */
  get entries(): { readonly conversationId: string; readonly entries: readonly HistoryItem[] } | null {
    const shown = this.#shown;
    return shown && shown.rev !== null ? { conversationId: shown.id, entries: shown.entries } : null;
  }

  /** Call after every change of the connection. Another server has other conversations. */
  useServer(address: string | null): void {
    if (address === this.#server) return;
    this.#server = address;
    this.#shown = null;
    this.#notice = null;
    this.#options.onChange();
  }

  /** No server is saved any more, so nothing is kept for it. */
  forget(): void {
    this.#options.memory.save(null);
  }

  onEvent(event: ServerEvent): void {
    if (event.type === 'hello') this.#onHello(event.sessions);
  }

  close(): void {
    this.#shown = null;
  }

  #onHello(sessions: readonly SessionSummary[]): void {
    if (this.#shown) return;
    const exists = (id: string) => sessions.some((session) => session.id === id);
    const last = this.#options.memory.load();
    if (!last) return;
    if (last.server === this.#server && exists(last.id)) this.#open(last.id);
    else this.#options.memory.save(null);
  }

  #open(id: string): void {
    const shown: Shown = { id, status: 'idle', entries: [], partial: '', rev: null };
    this.#shown = shown;
    void this.#load(shown);
    this.#options.onChange();
  }

  async #load(shown: Shown): Promise<void> {
    const history = await this.#options.request({
      method: 'GET',
      path: `/v1/sessions/${shown.id}?project=${this.#options.project}`,
      answer: SessionHistorySchema,
      maxLength: MAX_HISTORY_LENGTH,
    });
    if (shown !== this.#shown) return;
    Object.assign(shown, { entries: history.history, partial: history.partial, rev: history.rev, status: history.session.status });
    this.#options.onEntries(0);
    this.#options.onChange();
  }
}
