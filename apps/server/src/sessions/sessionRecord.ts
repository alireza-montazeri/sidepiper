import type { HistoryItem, LastRequest, ServerEvent, SessionHistory, SessionMode, SessionSummary } from '@sidepiper/protocol';

const LONGEST_TITLE = 60;

type Body<Event> = Event extends { sessionId: string; rev: number } ? Omit<Event, 'sessionId' | 'rev'> : never;

export interface NewSession {
  readonly id: string;
  readonly mode: SessionMode;
  readonly model: string;
}

/** What the user sees of one conversation. Every change goes out as an event with the next revision number. */
export class SessionRecord {
  readonly id: string;
  readonly #publish: (event: ServerEvent) => void;
  readonly #history: HistoryItem[] = [];
  #summary: SessionSummary;
  #partial = '';
  /** The next piece takes the place of the ones before it. */
  #startsOver = false;
  #rev = 0;

  constructor(session: NewSession, publish: (event: ServerEvent) => void) {
    this.id = session.id;
    this.#publish = publish;
    const now = Date.now();
    this.#summary = { ...session, title: '', status: 'idle', lastRequest: 'none', created: now, updated: now };
    this.#tellSummary();
  }

  get summary(): SessionSummary {
    return this.#summary;
  }

  /** Read in one go, so it fits the events that were sent before and after it. */
  get contents(): SessionHistory {
    return { session: this.#summary, history: this.#history, partial: this.#partial, rev: this.#rev };
  }

  beginRequest(text: string): void {
    this.#add({ kind: 'user', text });
    this.#change({ status: 'working', title: this.#summary.title || titleOf(text) });
  }

  /** Pieces that are still there belong to a text that Claude writes again. They stay until then, so nothing flickers. */
  beginText(): void {
    this.#startsOver = this.#partial !== '';
  }

  addPiece(text: string): void {
    const startsOver = this.#startsOver;
    this.#startsOver = false;
    this.#partial = startsOver ? text : this.#partial + text;
    this.#tell({ type: 'delta', text, startsOver });
  }

  /** The whole text, which takes the place of its pieces. */
  addReply(text: string): void {
    this.#partial = '';
    this.#add({ kind: 'assistant', text });
  }

  addError(text: string): void {
    this.#add({ kind: 'error', text });
  }

  endRequest(how: Exclude<LastRequest, 'none'>): void {
    this.#change({ status: 'idle', lastRequest: how });
  }

  #add(item: HistoryItem): void {
    this.#history.push(item);
    this.#tell({ type: 'item', index: this.#history.length - 1, item });
  }

  #change(details: Partial<SessionSummary>): void {
    this.#summary = { ...this.#summary, ...details, updated: Date.now() };
    this.#tellSummary();
  }

  #tellSummary(): void {
    this.#tell({ type: 'session', session: this.#summary });
  }

  #tell(event: Body<ServerEvent>): void {
    this.#rev += 1;
    this.#publish({ ...event, sessionId: this.id, rev: this.#rev });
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
