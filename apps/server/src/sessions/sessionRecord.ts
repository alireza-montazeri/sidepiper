import type { HistoryItem, LastRequest, ServerEvent, SessionHistory, SessionSummary } from '@sidepiper/protocol';
import { deleteSession, reasonOf, saveSession, type SavedSession } from './sessionFile';

const LONGEST_TITLE = 60;

type Body<Event> = Event extends { sessionId: string; rev: number } ? Omit<Event, 'sessionId' | 'rev'> : never;

export interface SessionRecordOptions {
  readonly saved: SavedSession;
  /** Holds everything that belongs to this conversation. */
  readonly folder: string;
  readonly publish: (event: ServerEvent) => void;
}

/** What the user sees of one conversation. Every change is saved, and goes out as an event with the next revision number. */
export class SessionRecord {
  readonly #folder: string;
  readonly #publish: (event: ServerEvent) => void;
  readonly #saved: SavedSession;
  /** The next piece takes the place of the ones before it. */
  #startsOver = false;

  constructor({ saved, folder, publish }: SessionRecordOptions) {
    this.#saved = saved;
    this.#folder = folder;
    this.#publish = publish;
  }

  get summary(): SessionSummary {
    return this.#saved.session;
  }

  /** Read in one go, so it fits the events that were sent before and after it. */
  get contents(): SessionHistory {
    const { session, history, partial, rev } = this.#saved;
    return { session, history, partial, rev };
  }

  announce(): void {
    this.#tellSummary();
    this.#save();
  }

  beginRequest(text: string): void {
    this.#add({ kind: 'user', text });
    this.#change({ status: 'working', title: this.summary.title || titleOf(text) });
  }

  /** Pieces that are still there belong to a text that Claude writes again. They stay until then, so nothing flickers. */
  beginText(): void {
    this.#startsOver = this.#saved.partial !== '';
  }

  addPiece(text: string): void {
    const startsOver = this.#startsOver;
    this.#startsOver = false;
    this.#saved.partial = startsOver ? text : this.#saved.partial + text;
    this.#tell({ type: 'delta', text, startsOver });
  }

  /** The whole text, which takes the place of its pieces. */
  addReply(text: string): void {
    this.#saved.partial = '';
    this.#add({ kind: 'assistant', text });
    this.#save();
  }

  addError(text: string): void {
    this.#add({ kind: 'error', text });
  }

  endRequest(how: Exclude<LastRequest, 'none'>): void {
    this.#change({ status: 'idle', lastRequest: how });
  }

  /** Throws if the file can't be deleted, because the conversation would be back after a restart. */
  delete(): void {
    deleteSession(this.#folder);
    this.#tell({ type: 'session_deleted' });
  }

  #add(item: HistoryItem): void {
    const { history } = this.#saved;
    history.push(item);
    this.#tell({ type: 'item', index: history.length - 1, item });
  }

  #change(details: Partial<SessionSummary>): void {
    this.#saved.session = { ...this.summary, ...details, updated: Date.now() };
    this.#tellSummary();
    this.#save();
  }

  #tellSummary(): void {
    this.#tell({ type: 'session', session: this.summary });
  }

  #tell(event: Body<ServerEvent>): void {
    this.#saved.rev += 1;
    this.#publish({ ...event, sessionId: this.summary.id, rev: this.#saved.rev });
  }

  /** A full disk must not end a conversation, so a failure is only reported to the owner. The next change tries again. */
  #save(): void {
    try {
      saveSession(this.#folder, this.#saved);
    } catch (error) {
      console.error(
        `Couldn't save a conversation (${reasonOf(error)}). It goes on, but is lost if the server stops now. Check that the disk has space and that this user owns that folder.`,
      );
    }
  }
}

/** The start of the first line that says something. Counts what people call characters, so that no emoji is cut in half. */
function titleOf(text: string): string {
  const [line = ''] = text.trim().split('\n');
  let title = '';
  let length = 0;
  for (const { segment } of new Intl.Segmenter().segment(line.trimEnd())) {
    if (++length > LONGEST_TITLE) break;
    title += segment;
  }
  return title;
}
