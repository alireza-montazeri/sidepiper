import type { ServerEvent, SessionSummary } from '@sidepiper/protocol';
import * as z from 'zod';
import type { Kept } from '../chat/drafts';

/** What is kept between starts of VS Code: the conversations whose request hadn't ended, and the server that has them. */
const SavedRequestsSchema = z.object({ server: z.string(), conversations: z.array(z.string()) });
export type SavedRequests = z.infer<typeof SavedRequestsSchema>;

/** What came of a message that was on its way. */
export interface SentMessage {
  /** Call with what the server answered. */
  arrived(session: SessionSummary): void;
  /** Call only if the server said no. A message without an answer may have arrived. */
  refused(): void;
}

/** The server may not have the message yet, so whatever it says has ended is an earlier request. */
const ON_ITS_WAY = Infinity;

/** From before VS Code started, so whatever the server says now is newer. */
const EARLIER = 0;

/**
 * The Code conversations in which the user has asked for something from this window, and Claude isn't done. Claude's
 * calls are carried out only for these (D-62). Only what the user does adds one, because a server that was taken over
 * could say anything. What the server says can only take one away. They are kept for the folder between starts of VS
 * Code, because Claude waits while it is closed.
 */
export class OpenRequests {
  /** When each request started, by the clock of the server. */
  readonly #started = new Map<string, number>();
  readonly #kept: Kept<SavedRequests | null>;
  readonly #onEnd: (id: string) => void;
  #server: string;

  /** @param onEnd Told of each conversation in which the user no longer waits for Claude. */
  constructor(kept: Kept<SavedRequests | null>, onEnd: (id: string) => void) {
    this.#kept = kept;
    this.#onEnd = onEnd;
    const { server, conversations } = SavedRequestsSchema.catch({ server: '', conversations: [] }).parse(kept.load());
    this.#server = server;
    for (const id of conversations) this.#started.set(id, EARLIER);
  }

  has(id: string): boolean {
    return this.#started.has(id);
  }

  /** Call before the message goes out, because Claude's first call can arrive before the server's answer does. */
  begin(id: string): SentMessage {
    const before = this.#started.get(id);
    this.#started.set(id, ON_ITS_WAY);
    this.#save();
    return {
      arrived: (session) => {
        this.#follow(session);
      },
      refused: () => {
        if (before === undefined) this.end(id);
        // An earlier request may still be running, unless the user has ended it since.
        else if (this.has(id)) this.#started.set(id, before);
      },
    };
  }

  /** The user stopped Claude or deleted the conversation, or it is gone. */
  end(id: string): void {
    if (!this.#started.delete(id)) return;
    this.#save();
    this.#onEnd(id);
  }

  /** Nothing the user asked for on one server lets another one in. */
  useServer(address: string): void {
    if (address === this.#server) return;
    this.#server = address;
    this.clear();
  }

  /** The user disconnected, so nothing is kept. */
  clear(): void {
    const ended = [...this.#started.keys()];
    this.#started.clear();
    this.#save();
    for (const id of ended) this.#onEnd(id);
  }

  onEvent(event: ServerEvent): void {
    switch (event.type) {
      case 'hello':
        this.#onHello(event.sessions);
        break;
      case 'session':
        this.#follow(event.session);
        break;
      case 'session_deleted':
        this.end(event.sessionId);
        break;
      default:
        break;
    }
  }

  /** Requests may have ended while there was no connection, and conversations may have gone. */
  #onHello(sessions: readonly SessionSummary[]): void {
    for (const session of sessions) this.#follow(session);
    const listed = new Set(sessions.map(({ id }) => id));
    // The list may have been made just before a new conversation, so one with a message on its way stays.
    for (const [id, started] of this.#started) if (started !== ON_ITS_WAY && !listed.has(id)) this.end(id);
  }

  #save(): void {
    this.#kept.save(this.#started.size === 0 ? null : { server: this.#server, conversations: [...this.#started.keys()] });
  }

  /**
   * Events and answers come over different connections, so news from before the message can arrive after it. The times
   * tell them apart.
   */
  #follow({ id, status, updated }: SessionSummary): void {
    const started = this.#started.get(id);
    if (started === undefined) return;
    if (status === 'working') this.#started.set(id, updated);
    else if (updated > started) this.end(id);
  }
}
