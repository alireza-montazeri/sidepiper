import { randomUUID } from 'node:crypto';
import { Refusal } from './projectPath';
import type { Decision, Question } from './workspaceTools';

/** A question that the user hasn't answered yet. */
export type OpenQuestion = Question & { readonly id: string };

/**
 * The questions that wait for the user, at most one in each conversation. Nothing that needs a yes happens without going
 * through here. A question that is withdrawn is gone, so an answer that comes a moment later counts for nothing.
 */
export class Approvals {
  readonly #open = new Map<string, { readonly question: OpenQuestion; readonly decide: (decision: Decision) => void }>();
  readonly #onChange: () => void;

  constructor(onChange: () => void) {
    this.#onChange = onChange;
  }

  of(conversation: string): OpenQuestion | null {
    return this.#open.get(conversation)?.question ?? null;
  }

  /** The conversations that wait for an answer. */
  get conversations(): string[] {
    return [...this.#open.keys()];
  }

  find(id: string): OpenQuestion | null {
    for (const { question } of this.#open.values()) if (question.id === id) return question;
    return null;
  }

  /** Settles with what the user decided, or with false when the question is withdrawn. */
  async ask(question: Question, signal?: AbortSignal): Promise<Decision> {
    const { conversation } = question;
    // Claude does one such thing at a time, so only a server that was taken over gets here.
    if (this.#open.has(conversation)) throw new Refusal('The user is still deciding about something else in this conversation. Wait for that answer, then try again.');
    if (signal?.aborted === true) return false;
    const withdraw = () => {
      this.withdraw(conversation);
    };
    try {
      return await new Promise((decide) => {
        this.#open.set(conversation, { question: { ...question, id: randomUUID() }, decide });
        signal?.addEventListener('abort', withdraw);
        this.#onChange();
      });
    } finally {
      signal?.removeEventListener('abort', withdraw);
    }
  }

  /**
   * Does nothing if the question is no longer there. Only a command remembers an answer for the rest of the conversation,
   * so that answer to any other question is no answer at all: the panel never offers it, and a yes must be a yes.
   */
  answer(id: string, decision: Decision): void {
    const question = this.find(id);
    if (!question) return;
    const isCommand = question.kind === 'run' || question.kind === 'start';
    if (decision === 'forConversation' && !isCommand) return;
    this.#close(question.conversation, decision);
  }

  withdraw(conversation: string): void {
    this.#close(conversation, false);
  }

  #close(conversation: string, decision: Decision): void {
    const open = this.#open.get(conversation);
    if (!open) return;
    this.#open.delete(conversation);
    open.decide(decision);
    this.#onChange();
  }
}
