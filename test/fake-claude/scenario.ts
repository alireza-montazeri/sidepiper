/** What the fake Claude should imitate. */
export interface Scenario {
  /** What Claude finds when it leaves the owner's own settings out. */
  readonly signIn: 'none' | 'subscription' | 'apiKey' | 'apiKeyHelper' | 'cloudProvider' | 'somethingNew';
  /** Wins over every other sign-in, unless Claude is told to leave those settings out. */
  readonly apiKeyInUserSettings?: boolean;
  /**
   * notJson: answers the sign-in question with a sentence. otherFormat: with fields SidePiper does not know.
   * hangs: never answers anything.
   */
  readonly fault?: 'notJson' | 'otherFormat' | 'hangs';
  /** What Claude does after each message. Looked up again for every message. */
  readonly reply?: readonly Step[];
  /**
   * What Claude does instead after a message with exactly this text, attachments aside. Several conversations can then
   * go differently at once, such as one that asks for a change, one that fails and one that works on.
   */
  readonly replies?: Readonly<Record<string, readonly Step[]>>;
  /** slow: holds before it says that it is ready. crashesAfterSaving: ends before that, but already knows the message. */
  readonly start?: 'slow' | 'crashesAfterSaving';
  /** Reported instead of the tools that were asked for. */
  readonly tools?: readonly string[];
  readonly ignoresInterrupts?: boolean;
  /** Takes longer to end than a new one takes to start. */
  readonly endsSlowly?: boolean;
  /** Saves the conversation only when the reply ends. Claude Code may not have written it yet right after its first text. */
  readonly savesLate?: boolean;
  /** Anthropic refuses every picture, so Claude Code removes them and says so as an error. */
  readonly refusesPictures?: boolean;
  /** Models that Anthropic refuses for this account. Claude Code then says so as an error, and knows the message. */
  readonly refusedModels?: readonly string[];
  /** One of the two things that keep Claude from reading a file named in a message, switched off. */
  readonly brokenFileBlock?: 'setting' | 'rule';
}

/**
 * One thing that happens during a reply. A text that is still open at the end, or before a search, is finished first.
 *
 * write: the next piece of text. search: one web search. hold: waits for `goOn`, or for an interrupt.
 * retry: the connection to Anthropic failed, so an open text starts over. error: Claude gives up with this message.
 * print: a line as it is, or the start of one that never ends. crash: the program ends in the middle.
 * call: one call of a tool from a tool server, such as "read_file", and a wait for its result. If the user said no to it
 * and there is `whenRefused`, Claude writes that and the reply ends there, as Claude is told to. calls: several at once.
 */
export type Step =
  | { readonly write: string }
  | { readonly search: string }
  | { readonly call: ToolCall; readonly whenRefused?: string }
  | { readonly calls: readonly ToolCall[] }
  | { readonly error: string }
  | { readonly print: string; readonly isUnended?: boolean }
  | 'hold'
  | 'retry'
  | 'crash';

/** A tool by the name its server gives it, without "mcp__<server>__", and what Claude sends it. */
export interface ToolCall {
  readonly tool: string;
  readonly args: object;
}

/** What one call of a tool gave back to Claude. */
export interface Received {
  readonly sessionId: string;
  readonly tool: string;
  readonly args: object;
  readonly text: string;
  readonly isError: boolean;
}

/** One start of the fake Claude. */
export interface Call {
  readonly pid: number;
  readonly args: readonly string[];
}

/** One question that Claude would have sent to Anthropic. */
export interface Asked {
  readonly model: string;
  /** Everything Claude still knew, oldest first, such as "user: Hello" and "assistant: Hi". */
  readonly known: readonly string[];
}
