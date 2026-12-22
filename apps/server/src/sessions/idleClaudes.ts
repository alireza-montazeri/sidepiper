/**
 * The Claudes that have nothing to do, the one that waited longest first. Each takes about 100 MB, so someone with the
 * access key could otherwise fill the memory by going through many conversations. Ending one loses nothing: the
 * conversation is on disk, and its next message starts a Claude that knows all of it.
 */
export class IdleClaudes {
  readonly #limit: number;
  /** A Map keeps the order in which they were added. */
  readonly #waiting = new Map<object, () => void>();

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** The conversation's Claude has nothing to do. If too many wait, the one that waited longest is ended at once. */
  add(conversation: object, end: () => void): void {
    this.#waiting.delete(conversation);
    this.#waiting.set(conversation, end);
    for (const [oldest, endOldest] of this.#waiting) {
      if (this.#waiting.size <= this.#limit) break;
      this.#waiting.delete(oldest);
      endOldest();
    }
  }

  /** Its Claude works again, or is gone. Only one that waits can be ended from here. */
  remove(conversation: object): void {
    this.#waiting.delete(conversation);
  }
}
