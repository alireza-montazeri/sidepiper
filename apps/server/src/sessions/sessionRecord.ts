import type { Attached, HistoryItem, LastRequest, Retry, ServerEvent, SessionHistory, SessionSummary } from '@sidepiper/protocol';
import { DEFAULT_EFFORT, type Choice } from '../claude/models';
import type { StepEnd } from '../tools/toolCalls';
import { deleteSession, reasonOf, saveSession, type SavedSession } from './sessionFile';

type KnownToClaude = SavedSession['knownToClaude'];

const LONGEST_TITLE = 60;

/**
 * Pieces of text count too, and are far too many to save each one. So the file always has a number that hasn't been
 * reached yet. Only a server that crashes ever goes on from there, and leaves out the numbers in between.
 */
const REVS_SET_ASIDE = 10_000;

/** While saving fails, every piece of text would write the whole file again and say so in the log. */
const SAVE_RETRY_MS = 5_000;

type WithoutNumber<Event> = Event extends { sessionId: string; rev: number } ? Omit<Event, 'sessionId' | 'rev'> : never;
type Change = WithoutNumber<ServerEvent>;

export interface SessionRecordOptions {
  readonly saved: SavedSession;
  /** Holds everything that belongs to this conversation. */
  readonly folder: string;
  readonly publish: (event: ServerEvent) => void;
}

/** What the user sees of one conversation. Every change goes out as an event with the next revision number. */
export class SessionRecord {
  readonly #folder: string;
  readonly #publish: (event: ServerEvent) => void;
  readonly #saved: SavedSession;
  #revOnDisk: number;
  /** The next piece takes the place of the ones before it. */
  #startsOver = false;
  /** About what the file takes. The text Claude is still writing isn't counted until it is finished. */
  #storedBytes: number;
  /** Set while saving fails: no change tries again before this time. */
  #retryAt: number | undefined;
  #isDeleted = false;
  /** The server is stopping. What still ends after that, such as a call whose connection closes, must not count as its end. */
  #isClosed = false;

  constructor({ saved, folder, publish }: SessionRecordOptions) {
    this.#saved = saved;
    this.#revOnDisk = saved.rev;
    this.#storedBytes = Buffer.byteLength(JSON.stringify(saved));
    this.#folder = folder;
    this.#publish = publish;
  }

  get summary(): SessionSummary {
    return this.#saved.session;
  }

  get choice(): Choice {
    const { model, effort = DEFAULT_EFFORT } = this.summary;
    return { model, effort };
  }

  /** Read in one go, so it fits the events that were sent before and after it. */
  get contents(): SessionHistory {
    const { session, history, partial, rev } = this.#saved;
    return { session, history, partial, rev };
  }

  /** Whether Claude Code has saved this conversation. Only starting it shows whether that is true. */
  get knownToClaude(): KnownToClaude {
    return this.#saved.knownToClaude;
  }

  set knownToClaude(known: KnownToClaude) {
    this.#saved.knownToClaude = known;
  }

  get lostText(): string {
    return this.#saved.lostText;
  }

  get storedBytes(): number {
    return this.#storedBytes;
  }

  announce(): void {
    this.#commit({ type: 'session', session: this.summary });
  }

  /** A message of only files takes its title from the first one. */
  beginRequest(text: string, attachments: readonly Attached[], choice: Choice): void {
    const title = this.summary.title || titleOf(text.trim() === '' ? (attachments[0]?.name ?? '') : text);
    const item: HistoryItem = attachments.length > 0 ? { kind: 'user', text, attachments: [...attachments] } : { kind: 'user', text };
    this.#commit(this.#add(item), this.#change({ status: 'working', ...choice, title }));
  }

  /** Undefined if no message of this conversation had a picture with this ID. */
  findPicture(id: string): Extract<Attached, { kind: 'picture' }> | undefined {
    for (const item of this.#saved.history) {
      const found = item.kind === 'user' ? item.attachments?.find((attached) => attached.kind === 'picture' && attached.id === id) : undefined;
      if (found?.kind === 'picture') return found;
    }
    return undefined;
  }

  /** Pieces that are still there belong to a text that Claude writes again. They stay until then, so nothing flickers. */
  beginText(): void {
    this.#startsOver = this.#saved.partial !== '';
    this.#stopRetrying();
  }

  /** Claude Code tries to reach Anthropic again. Said until text comes, or the request ends. */
  retrying(retry: Retry): void {
    this.#commit(this.#setRetry(retry));
  }

  addPiece(text: string): void {
    const startsOver = this.#startsOver;
    this.#startsOver = false;
    this.#saved.partial = startsOver ? text : this.#saved.partial + text;
    // Claude Code saves a new conversation about when the first text comes, but it may not have written it yet.
    if (this.#saved.knownToClaude === 'no') this.#saved.knownToClaude = 'likely';
    this.#saved.lostText = '';
    this.#stopRetrying();
    this.#tell({ type: 'delta', text, startsOver });
  }

  /** The whole text, which takes the place of its pieces. */
  addReply(text: string): void {
    this.#saved.partial = '';
    this.#stopRetrying();
    this.#commit(this.#add({ kind: 'assistant', text }));
  }

  addNote(text: string): void {
    this.#commit(this.#add({ kind: 'note', text }));
  }

  /**
   * One thing Claude does on the user's computer, by its tool and what it is about, such as a path. Never what it found,
   * which can be anything in the project. Returns where the step is, so that it can end later.
   */
  addStep(tool: string, target: string): number {
    this.#stopRetrying();
    const change = this.#add({ kind: 'step', tool, target, status: 'running' });
    this.#commit(change);
    return this.#saved.history.length - 1;
  }

  /** Changes nothing if the step has ended already. */
  endStep(index: number, end: StepEnd): void {
    const item = this.#saved.history[index];
    if (item?.kind !== 'step' || item.status !== 'running') return;
    this.#commit(this.#replace(index, { ...item, ...end }));
  }

  /** A text that Claude won't finish stays, because the user has read it. Claude has to be told about it later. */
  endRequest(how: Exclude<LastRequest, 'none'>, lastItem?: HistoryItem): void {
    const { partial } = this.#saved;
    const changes: Change[] = [];
    if (partial.trim() !== '') {
      this.#saved.lostText = partial;
      changes.push(this.#add({ kind: 'assistant', text: partial }));
    }
    this.#saved.partial = '';
    // The text that would have started over is gone, so the next request starts afresh.
    this.#startsOver = false;
    // Only after the server stopped in the middle of a call: otherwise each step has ended with its call by now.
    for (const [index, item] of this.#saved.history.entries()) {
      if (item.kind === 'step' && item.status === 'running') changes.push(this.#replace(index, { ...item, status: 'stopped', interrupted: true }));
    }
    if (lastItem) changes.push(this.#add(lastItem));
    const failure = how === 'failed' && lastItem?.kind === 'error' ? { problem: lastItem.text } : {};
    this.#commit(...changes, this.#change({ status: 'idle', lastRequest: how, ...failure }));
  }

  /** Throws if the file can't be deleted, because the conversation would be back after a restart. */
  delete(): void {
    deleteSession(this.#folder);
    // Saving again would bring it back.
    this.#revOnDisk = Infinity;
    this.#tell({ type: 'session_deleted' });
    this.#isDeleted = true;
  }

  /** Nothing changes after this. */
  close(): void {
    if (this.#revOnDisk !== this.#saved.rev) this.#save(this.#saved.rev);
    this.#isClosed = true;
  }

  #add(item: HistoryItem): Change {
    const { history } = this.#saved;
    history.push(item);
    // Counted as it is written, also while saving fails. One more for the comma.
    this.#storedBytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    return { type: 'item', index: history.length - 1, item };
  }

  #replace(index: number, item: HistoryItem): Change {
    this.#saved.history[index] = item;
    return { type: 'item', index, item };
  }

  /** Only the end of a request says how it failed, so every other change leaves that out. A request that starts or ends is no longer retrying. */
  #change({ problem, ...details }: Partial<SessionSummary>): Change {
    const session: SessionSummary = { ...this.summary, ...details, updated: Date.now() };
    delete session.problem;
    delete session.retry;
    this.#saved.session = problem === undefined ? session : { ...session, problem };
    return { type: 'session', session: this.summary };
  }

  /** Not when the request started or ended, so the time stays. */
  #setRetry(retry: Retry | undefined): Change {
    const session: SessionSummary = { ...this.summary };
    delete session.retry;
    this.#saved.session = retry === undefined ? session : { ...session, retry };
    return { type: 'session', session: this.summary };
  }

  #stopRetrying(): void {
    if (this.summary.retry) this.#commit(this.#setRetry(undefined));
  }

  /** Saved first, so that nobody sees something that a crash could undo. */
  #commit(...changes: readonly Change[]): void {
    // What still ends after it, such as a step, concerns nobody any more.
    if (this.#isDeleted || this.#isClosed) return;
    this.#saveSoon();
    for (const change of changes) this.#tell(change);
  }

  #tell(change: Change): void {
    this.#saved.rev += 1;
    if (this.#saved.rev > this.#revOnDisk) this.#saveSoon();
    this.#publish({ ...change, sessionId: this.summary.id, rev: this.#saved.rev });
  }

  #saveSoon(): void {
    if (this.#retryAt === undefined || Date.now() >= this.#retryAt) this.#save();
  }

  /** A full disk must not end a conversation, so a failure is only reported to the owner, once until saving works again. */
  #save(rev = this.#saved.rev + REVS_SET_ASIDE): void {
    try {
      saveSession(this.#folder, { ...this.#saved, rev });
      this.#revOnDisk = rev;
      this.#retryAt = undefined;
    } catch (error) {
      if (this.#retryAt === undefined) {
        console.error(
          `Couldn't save a conversation (${reasonOf(error)}). It goes on, and saving is tried again every few seconds, but what is new is lost if the server stops now. Check that the disk has space and that this user owns that folder.`,
        );
      }
      this.#retryAt = Date.now() + SAVE_RETRY_MS;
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
