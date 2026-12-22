import type { Actor, ErrorItem } from '@sidepiper/protocol';
import type { ToolFault } from '../workspace/toolCallControl';
import type { Problem } from '../connection/problems';

/** Where the user saw a problem. */
export type ProblemPlace = 'connection' | 'connectForm' | 'chat' | 'code' | 'agents' | 'reply';

export interface LoggedProblem {
  /** Milliseconds since 1970. */
  readonly at: number;
  readonly kind: string;
  readonly actor: Actor | 'unknown';
  readonly place: ProblemPlace;
  /** Only for a fault in one of SidePiper's tools. */
  readonly fault?: ToolFault;
}

const KEPT = 20;

/**
 * The last problems the user was shown, for the details for support. In memory only, and never with their words: those
 * can name the server, the folder or the account.
 */
export class ProblemLog {
  #entries: readonly LoggedProblem[] = [];
  /** What showed at the last look, so that a problem that stays isn't counted again. */
  #showing = new Set<string>();

  /** Notes each problem that wasn't showing at the last call. */
  noteShown(shown: readonly (readonly [Exclude<ProblemPlace, 'reply'>, Problem | null])[], now: number): void {
    const showing = new Set<string>();
    for (const [place, problem] of shown) {
      if (!problem) continue;
      const key = `${place}\n${problem.kind}\n${problem.summary}`;
      showing.add(key);
      if (!this.#showing.has(key)) this.#add({ at: now, kind: problem.kind, actor: problem.actor, place });
    }
    this.#showing = showing;
  }

  /** A reply that ended with a problem, as it arrived. An older server names no cause and no actor. */
  noteReply({ cause, actor }: ErrorItem, now: number): void {
    this.#add({ at: now, kind: cause ?? 'unnamed', actor: actor ?? 'unknown', place: 'reply' });
  }

  /** Claude was told only that the tool failed, so nothing showed. */
  noteFault(fault: ToolFault, now: number): void {
    this.#add({ at: now, kind: 'toolFailed', actor: 'nobody', place: 'code', fault });
  }

  /** Newest first. */
  get entries(): readonly LoggedProblem[] {
    return this.#entries;
  }

  #add(entry: LoggedProblem): void {
    this.#entries = [entry, ...this.#entries].slice(0, KEPT);
  }
}
