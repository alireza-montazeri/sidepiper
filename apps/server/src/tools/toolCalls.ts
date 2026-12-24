import type { MissingProgram, StepOutcome, StepStatus, ToolName } from '@sidepiper/protocol';

/** What Claude is told about one call. An error is something Claude should know went wrong. */
export interface ToolOutcome {
  readonly text: string;
  readonly isError: boolean;
  /** Only for the history: what became of the file. */
  readonly outcome?: StepOutcome | undefined;
  /** Only for the history: nobody knows what came of the call. */
  readonly interrupted?: true | undefined;
  /** Only for the history: the command failed because this program isn't installed. */
  readonly missingProgram?: MissingProgram | undefined;
}

/** One call from Claude that waits for the user's computer. */
export interface WaitingCall {
  readonly callId: string;
  /** Counts the calls of every conversation on this server, so that those of a project are offered in the order Claude made them. */
  readonly made: number;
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
  static #made = 0;
  readonly #waiting = new Map<string, WaitingCall>();

  add(call: Omit<WaitingCall, 'made'>): void {
    this.#waiting.set(call.callId, { ...call, made: ToolCalls.#made++ });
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

/** The argument that says what a call is about, in the order they are looked for. */
const ABOUT = ['text', 'path', 'command', 'url', 'app_id'];

/**
 * What a call is about, for its step in the history: the path, the text to find, the command, the address or the app.
 * Empty for the whole project. Never what a tool found or a command printed.
 */
export function targetOf(args: Readonly<Record<string, unknown>>): string {
  const about = ABOUT.map((name) => args[name]).find((value): value is string => typeof value === 'string') ?? '';
  const [line = ''] = about.trim().split(/\r?\n/);
  return line.length > LONGEST_TARGET ? `${line.slice(0, LONGEST_TARGET)}…` : line;
}

/** How a step ended. */
export interface StepEnd {
  readonly status: Exclude<StepStatus, 'running'>;
  readonly outcome?: StepOutcome;
  readonly interrupted?: true;
  readonly missingProgram?: MissingProgram;
  readonly blocked?: true;
}

export function stepEndOf({ isError, outcome, interrupted, missingProgram }: ToolOutcome): StepEnd {
  if (interrupted) return { status: 'stopped', interrupted };
  return { status: isError ? 'failed' : 'done', ...(outcome && { outcome }), ...(missingProgram && { missingProgram }) };
}
