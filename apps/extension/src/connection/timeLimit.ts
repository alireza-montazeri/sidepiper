/** Cancels an attempt that takes too long. */
export class TimeLimit {
  readonly #cancel = new AbortController();
  #timer: NodeJS.Timeout | undefined;
  #expired = false;

  /** Ends every request of the attempt, whether the time ran out or the attempt is over. */
  get signal(): AbortSignal {
    return this.#cancel.signal;
  }

  get expired(): boolean {
    return this.#expired;
  }

  /** Counts from now, whatever was left before. */
  restart(milliseconds: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#expired = true;
      this.#cancel.abort();
    }, milliseconds);
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#cancel.abort();
  }
}
