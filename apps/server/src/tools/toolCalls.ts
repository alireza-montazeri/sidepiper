import type { StepOutcome, StepStatus, ToolName } from '@sidepiper/protocol';

/** What Claude is told about one call. An error is something Claude should know went wrong. */
export interface ToolOutcome {
  readonly text: string;
  readonly isError: boolean;
  /** Only for the history: what became of the file. */
  readonly outcome?: StepOutcome | undefined;
}

/** One call from Claude that waits for the user's computer. */
export interface WaitingCall {
  readonly callId: string;
  /** The number Claude gave the call, which a cancel message names. */
  readonly requestId: string | number;
  readonly tool: ToolName;
  readonly args: unknown;
  /** Where the call is in the conversation's history. */
  readonly step: number;
  /** Passes the outcome on to Claude. */
  readonly answer: (outcome: ToolOutcome) => void;
}

/**
 * The calls of one conversation that wait for the user's computer. A call is taken out as it ends, so whatever ends it
 * second, such as a late or repeated result, finds nothing and changes nothing.
 */
export class ToolCalls {
  readonly #waiting = new Map<string, WaitingCall>();

  add(call: WaitingCall): void {
    this.#waiting.set(call.callId, call);
  }

  /** Oldest first. */
  get waiting(): WaitingCall[] {
    return [...this.#waiting.values()];
  }

  /** Undefined if no such call waits. */
  take(callId: string): WaitingCall | undefined {
    const call = this.#waiting.get(callId);
    this.#waiting.delete(callId);
    return call;
  }
}

/** Longer search texts are cut in the history. */
const LONGEST_TARGET = 200;

/** What a call is about, for its step in the history: the path or the text to find. Empty for the whole project. */
export function targetOf(args: Readonly<Record<string, unknown>>): string {
  const about = typeof args.text === 'string' ? args.text : typeof args.path === 'string' ? args.path : '';
  const [line = ''] = about.trim().split(/\r?\n/);
  return line.length > LONGEST_TARGET ? `${line.slice(0, LONGEST_TARGET)}…` : line;
}

/** How a step ended. */
export interface StepEnd {
  readonly status: Exclude<StepStatus, 'running'>;
  readonly outcome?: StepOutcome;
}

export function stepEndOf({ isError, outcome }: ToolOutcome): StepEnd {
  return { status: isError ? 'failed' : 'done', ...(outcome && { outcome }) };
}
