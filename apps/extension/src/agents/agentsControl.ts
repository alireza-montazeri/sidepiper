import {
  MAX_SESSION_BYTES,
  SessionAnswerSchema,
  SessionHistorySchema,
  type Attachment,
  type ProjectId,
  type ServerEvent,
  type SessionSummary,
  type Skill,
} from '@sidepiper/protocol';
import type { ConversationKind, ConversationMemory } from '../chat/chatControl';
import { Choices, type LastChoice } from '../chat/choices';
import { Drafts, NEW, type Chosen, type Kept, type SavedDrafts } from '../chat/drafts';
import { skillStartedBy } from '../chat/skills';
import { RefusedError } from '../connection/answers';
import { UnansweredError, type Request } from '../connection/connection';
import type { Offer } from '../connection/offer';
import { ProblemError, type Problem } from '../connection/problems';
import type { DraftView, SendView, TaskBox } from '../panel/messages';
import type { AutoMode } from '../workspace/autoMode';
import type { OpenRequests, SentMessage } from '../workspace/openRequests';

const NO_SERVER: Problem = {
  summary: "Your message wasn't sent, because SidePiper isn't connected to a server.",
  nextStep: 'Connect to your server, then send it again.',
  field: null,
  actor: 'user',
  kind: 'noServer',
};

/** The text and the files changed after a try whose arrival couldn't be checked, and the server has that try. */
const STARTED_WITHOUT_CHANGES: Problem = {
  summary: 'Your first message had arrived after all, so the task started with it.',
  nextStep: "What you changed since wasn't sent. Send it to start another task, or clear the box.",
  field: null,
  actor: 'user',
  kind: 'startedWithoutChanges',
};

const SENT_TO_GONE: Problem = {
  summary: "Your message wasn't sent, because the conversation for it was deleted.",
  nextStep: 'Send it again to start the task.',
  field: null,
  actor: 'user',
  kind: 'sentToGone',
};

export interface AgentsControlOptions {
  readonly project: ProjectId;
  /** A task is a Code conversation. */
  readonly kind: Extract<ConversationKind, { mode: 'code' }>;
  /** Told what the user asks for, because that lets Claude use the project (D-62). */
  readonly openRequests: OpenRequests;
  readonly autoMode: AutoMode;
  /** The unsent first message of the next task. */
  readonly drafts: Kept<SavedDrafts>;
  /**
   * The conversation that the server made for a first message it hasn't accepted yet. Sending again goes there, so
   * that no empty conversation is left behind. Kept between starts of VS Code, as the text is.
   */
  readonly pending: ConversationMemory;
  readonly lastChoice: LastChoice;
  /** What the server said last about a Code conversation of this folder. Null if it hasn't listed it. */
  readonly find: (id: string) => SessionSummary | null;
  /** Tells the Code tab of a conversation that started here, so that its card shows at once. */
  readonly learn: (session: SessionSummary) => void;
  readonly isFolderReady: () => boolean;
  /** Throws a ProblemError. */
  readonly request: <Answer>(request: Request<Answer>) => Promise<Answer>;
  /** Something that the panel shows is different now. */
  readonly onChange: () => void;
  /** The extension changed the unsent message. */
  readonly onDraft: () => void;
}

/** What the Agents tab does with tasks, whichever conversation the Code tab shows. Doesn't use VS Code. */
export class AgentsControl {
  readonly #options: AgentsControlOptions;
  readonly #drafts: Drafts;
  readonly #choices: Choices;
  /** What a task can start with "/". */
  #skills: readonly Skill[] = [];
  /** Tasks the user has stopped, until the server says they are. */
  readonly #stopping = new Set<string>();
  #problem: Problem | null = null;
  #sending: SendView | null = null;
  #server: string | null = null;
  /** What the box held at the last try, as text and the IDs of its files. Unknown after VS Code starts again. */
  #lastTry: string | null = null;

  constructor(options: AgentsControlOptions) {
    this.#options = options;
    this.#drafts = new Drafts(options.drafts);
    this.#choices = new Choices(this.#drafts, options.lastChoice);
  }

  get stopping(): ReadonlySet<string> {
    return this.#stopping;
  }

  /** What went wrong last, with what to do about it. */
  get problem(): Problem | null {
    return this.#problem;
  }

  get box(): TaskBox {
    return { send: this.#sending, choice: this.#choices.view(NEW, undefined) };
  }

  get draft(): DraftView {
    return this.#drafts.view(NEW);
  }

  get #isSending(): boolean {
    return this.#sending?.status === 'sending';
  }

  /** Call after every change of the connection. */
  useServer(address: string | null, offer: Offer): void {
    this.#choices.useOffer(offer);
    this.#skills = offer.skills ?? [];
    if (address === this.#server) return;
    this.#server = address;
    this.#sending = null;
    this.#problem = null;
    this.#stopping.clear();
  }

  /** No server is saved any more, so nothing is kept for it. */
  forget(): void {
    this.#options.pending.save(null);
  }

  close(): void {
    this.#drafts.close();
  }

  /** What the panel says is typed now. */
  type(key: string, text: string): void {
    if (key === NEW && !this.#isSending) this.#drafts.type(NEW, text);
  }

  /** Not while a message is on its way, because what is attached then goes with it. */
  attach(key: string, files: readonly Attachment[]): void {
    if (key !== NEW || this.#isSending) return;
    this.#drafts.attach(NEW, files);
    this.#options.onDraft();
  }

  detach(key: string, id: string): void {
    if (key !== NEW || this.#isSending) return;
    this.#drafts.detach(NEW, id);
    this.#options.onDraft();
  }

  /** Counts for the next task. */
  choose(key: string, chosen: Chosen): void {
    if (key !== NEW) return;
    this.#choices.choose(NEW, undefined, chosen);
    this.#options.onChange();
  }

  /** Whether the next task goes in Auto mode. */
  get isAutoMode(): boolean {
    return this.#options.autoMode.isOn('new in Agents');
  }

  useAutoMode(key: string, isOn: boolean): void {
    if (key !== NEW) return;
    const { autoMode, pending } = this.#options;
    autoMode.turn('new in Agents', isOn);
    // The first message may have arrived although no answer came, and then Claude is working on it.
    const last = pending.load();
    if (!isOn && last) autoMode.turn(last.id, false);
    this.#options.onChange();
  }

  /**
   * Starts a task with its first message, as the Code tab starts a conversation, without opening it. The text stays in
   * the box until the server has accepted it.
   */
  async send(id: string, key: string, text: string): Promise<void> {
    const { project, kind, openRequests, autoMode, pending, request, find, onChange } = this.#options;
    const files = this.#drafts.filesOf(NEW);
    const server = this.#server;
    // Without a folder the tab has no box, so nobody is waiting for an answer.
    if (this.#isSending || key !== NEW || !this.#options.isFolderReady() || (text.trim() === '' && files.length === 0)) return;
    this.#drafts.type(NEW, text);
    const lastTry = this.#lastTry;
    const thisTry = JSON.stringify([text, this.#drafts.view(NEW).files.map(({ id }) => id)]);
    this.#lastTry = thisTry;
    const chosen = this.#choices.forNext(NEW, undefined);
    const sending: SendView = { id, status: 'sending' };
    this.#sending = sending;
    if (server === null) {
      this.#fail(sending, NO_SERVER);
      onChange();
      return;
    }
    onChange();
    const last = pending.load();
    let conversation = last?.server === server ? last.id : null;
    const isAgain = conversation !== null;
    let asked: SentMessage | undefined;
    try {
      const known = conversation === null ? null : find(conversation);
      // A message whose answer was lost may have arrived after all, and it must not be sent twice.
      if (known && (known.status === 'working' || known.lastRequest !== 'none')) {
        // Clearing the box would lose what the user changed, and sending it would make it the task's second message.
        if (thisTry === lastTry) this.#accept(sending, known);
        else this.#acceptOnly(sending, known);
        return;
      }
      if (conversation === null) {
        const { session } = await request({
          method: 'POST',
          path: '/v1/sessions',
          body: { project, ...kind, ...chosen },
          answer: SessionAnswerSchema,
        });
        conversation = session.id;
        pending.save({ server, id: conversation });
      }
      // Before the message goes out, because Claude's first call can arrive before the server's answer does.
      const sent = openRequests.begin(conversation);
      asked = sent;
      const isAutoMode = this.isAutoMode;
      const skill = skillStartedBy(text, this.#skills);
      const started = conversation;
      autoMode.turn(started, isAutoMode);
      const { session } = await request({
        method: 'POST',
        path: `/v1/sessions/${conversation}/messages?project=${project}`,
        // The model and the effort went with the new conversation. A later choice goes with the message.
        body: { text, ...(files.length > 0 && { attachments: files }), ...(isAgain && chosen), ...(skill && { skill: skill.name }), ...(isAutoMode && { autoMode: true }) },
        answer: SessionAnswerSchema,
      }).catch((error: unknown) => {
        if (error instanceof RefusedError) {
          sent.refused();
          // The next try gives it back, if the box still says so.
          autoMode.turn(started, false);
        }
        throw error;
      });
      sent.arrived(session);
      this.#accept(sending, session);
    } catch (error) {
      if (sending !== this.#sending) return;
      if (error instanceof UnansweredError && conversation !== null && asked) await this.#settle(sending, conversation, asked, error);
      else if (error instanceof RefusedError && error.status === 404) this.#fail(sending, SENT_TO_GONE, true);
      else this.#fail(sending, problemOf(error));
    } finally {
      onChange();
    }
  }

  async stop(id: string): Promise<void> {
    if (this.#stopping.has(id)) return;
    const { project, openRequests, request, onChange } = this.#options;
    this.#stopping.add(id);
    this.#problem = null;
    // At once, and whatever becomes of the request: the user wants nothing more from Claude now.
    openRequests.end(id);
    onChange();
    try {
      await request({ method: 'POST', path: `/v1/sessions/${id}/stop?project=${project}`, answer: SessionAnswerSchema });
    } catch (error) {
      this.#stopping.delete(id);
      const why = error instanceof ProblemError ? `${error.problem.summary} ` : '';
      this.#problem = { summary: "SidePiper couldn't stop Claude.", nextStep: `${why}Press Stop again.`, field: null, actor: 'user', kind: 'notStopped' };
      onChange();
    }
  }

  onEvent(event: ServerEvent): void {
    switch (event.type) {
      case 'session':
        if (event.session.status === 'idle' && this.#stopping.delete(event.sessionId)) this.#options.onChange();
        break;
      case 'session_deleted':
        if (this.#stopping.delete(event.sessionId)) this.#options.onChange();
        break;
      case 'hello': {
        const working = new Set(event.sessions.filter(({ status }) => status === 'working').map(({ id }) => id));
        for (const id of this.#stopping) if (!working.has(id)) this.#stopping.delete(id);
        break;
      }
      default:
        break;
    }
  }

  /** No answer came, so the conversation says whether the message arrived. */
  async #settle(sending: SendView, conversation: string, asked: SentMessage, unanswered: UnansweredError): Promise<void> {
    const { project, request } = this.#options;
    try {
      const { session, history } = await request({
        method: 'GET',
        path: `/v1/sessions/${conversation}?project=${project}`,
        answer: SessionHistorySchema,
        maxLength: MAX_SESSION_BYTES,
      });
      if (sending !== this.#sending) return;
      if (history.some(({ kind }) => kind === 'user')) {
        asked.arrived(session);
        this.#accept(sending, session);
        return;
      }
      asked.refused();
      this.#fail(sending, unanswered.problem);
    } catch (error) {
      if (sending !== this.#sending) return;
      if (error instanceof RefusedError && error.status === 404) {
        asked.refused();
        this.#fail(sending, SENT_TO_GONE, true);
      }
      // It may still have arrived, so Claude may go on. Sending again first looks whether it did.
      else this.#fail(sending, unanswered.problem);
    }
  }

  #accept(sending: SendView, session: SessionSummary): void {
    this.#sending = { id: sending.id, status: 'accepted' };
    this.#options.pending.save(null);
    this.#options.autoMode.turn('new in Agents', false);
    this.#drafts.sent(NEW);
    this.#options.learn(session);
    this.#options.onDraft();
  }

  /** The task started with an earlier try, and the box keeps what is in it now, to start another one. */
  #acceptOnly(sending: SendView, session: SessionSummary): void {
    this.#sending = { id: sending.id, status: 'failed', problem: STARTED_WITHOUT_CHANGES };
    this.#options.pending.save(null);
    this.#options.autoMode.turn('new in Agents', false);
    this.#options.learn(session);
  }

  #fail(sending: SendView, problem: Problem, isGone = false): void {
    if (isGone) this.#options.pending.save(null);
    this.#sending = { id: sending.id, status: 'failed', problem };
  }
}

function problemOf(error: unknown): Problem {
  if (error instanceof ProblemError) return error.problem;
  return { summary: 'Something went wrong inside SidePiper.', nextStep: 'Try again. If it keeps happening, reload the window.', field: null, actor: 'user', kind: 'inside' };
}
