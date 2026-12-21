import { randomUUID } from 'node:crypto';
import { Refusal } from './projectPath';
import type { Question } from './workspaceTools';

/** A question that the user hasn't answered yet. */
export interface OpenQuestion extends Question {
  readonly id: string;
}

/**
 * The questions that wait for the user, at most one in each conversation. Nothing that needs a yes happens without going
 * through here. A question that is withdrawn is gone, so an answer that comes a moment later counts for nothing.
 */
export class Approvals {
  readonly #open = new Map<string, { readonly question: OpenQuestion; readonly decide: (isAllowed: boolean) => void }>();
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

  /** Settles with whether the user said yes, or with false when the question is withdrawn. */
  async ask(question: Question, signal?: AbortSignal): Promise<boolean> {
    const { conversation } = question;
    // Claude makes one change at a time, so only a server that was taken over gets here.
    if (this.#open.has(conversation)) throw new Refusal('The user is still deciding about another change in this conversation. Wait for that answer, then try again.');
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

  /** Does nothing if the question is no longer there. */
  answer(id: string, isAllowed: boolean): void {
    const question = this.find(id);
    if (question) this.#close(question.conversation, isAllowed);
  }

  withdraw(conversation: string): void {
    this.#close(conversation, false);
  }

  #close(conversation: string, isAllowed: boolean): void {
    const open = this.#open.get(conversation);
    if (!open) return;
    this.#open.delete(conversation);
    open.decide(isAllowed);
    this.#onChange();
  }
}
