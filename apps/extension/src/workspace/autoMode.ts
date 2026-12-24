import type { Offer } from '../connection/offer';

/** Stands for a conversation that doesn't exist yet. Each message box has its own. */
export type NewIn = 'new in Code' | 'new in Agents';

/**
 * The conversations in which the user turned on Auto mode, where Claude Code's own check decides instead of the user
 * (D-127). Only the user's click turns it on. It is kept in memory only, so that closing VS Code turns it off everywhere.
 */
export class AutoMode {
  readonly #on = new Set<string>();
  #isOffered = false;

  /** Call after every change of the connection. */
  useOffer({ autoMode = false }: Offer): void {
    this.#isOffered = autoMode;
    // Otherwise it would come back by itself with a server that has it again, after a time in which everything asked.
    if (!autoMode) this.clear();
  }

  get isOffered(): boolean {
    return this.#isOffered;
  }

  /** Never with a server that doesn't know it. */
  isOn(conversation: string): boolean {
    return this.#isOffered && this.#on.has(conversation);
  }

  turn(conversation: string, isOn: boolean): void {
    if (isOn) this.#on.add(conversation);
    else this.#on.delete(conversation);
  }

  /** The server has made the conversation for a first message. The next new one starts without it. */
  move(from: NewIn, to: string): void {
    this.turn(to, this.#on.delete(from));
  }

  clear(): void {
    this.#on.clear();
  }
}
