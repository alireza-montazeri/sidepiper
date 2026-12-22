/** A request that keeps no more than this may also use the room that large ones leave free. */
const SMALL_REQUEST_BYTES = 1024 * 1024;

export interface HeldLimits {
  /** What all requests together may keep in memory while they arrive and are answered. */
  readonly heldBytes: number;
  /** The part of it that only small requests may use, so that an answer of a tool still goes while large messages fill the rest. */
  readonly heldForSmallBytes: number;
}

/**
 * Counts what the requests that arrive now keep, so that many large ones at once can't fill the server's memory. Someone
 * with the access key could otherwise send hundreds of messages of 25 MB at the same time.
 */
export class HeldBytes {
  readonly #limits: HeldLimits;
  #held = 0;

  constructor(limits: HeldLimits) {
    this.#limits = limits;
  }

  /** Room for `more` bytes of a request that holds `holding` already. False, and nothing taken, if there is none. */
  take(more: number, holding: number): boolean {
    const { heldBytes, heldForSmallBytes } = this.#limits;
    const allowed = holding + more <= SMALL_REQUEST_BYTES ? heldBytes : heldBytes - heldForSmallBytes;
    if (this.#held + more > allowed) return false;
    this.#held += more;
    return true;
  }

  give(bytes: number): void {
    this.#held -= bytes;
  }
}
