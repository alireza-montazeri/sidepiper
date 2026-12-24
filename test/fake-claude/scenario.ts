import type { Mark } from './alive';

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
  /** The line that says Claude is ready names the source of its key as null, as a newer Claude Code might. */
  readonly keySourceIsNull?: boolean;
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
  /** In Auto mode, its check stops every call whose arguments hold this text. The check of the real program is a model. */
  readonly checkStops?: string;
  /**
   * Asked for Auto mode, it doesn't have it. says: it starts in another mode, as its documentation has it. hides: it says that
   * the mode is on and then refuses each call, as Claude Code 2.1.351 did with Haiku 4.5 on 24 December 2026.
   */
  readonly noAutoMode?: 'says' | 'hides';
  /** The plugins its owner installed, each with a skill for every folder in its "skills". */
  readonly plugins?: readonly { readonly folder: string; readonly enabled: boolean }[];
  /** Too old to say which skills it has. */
  readonly knowsNoSkillList?: boolean;
  /** One of the two things that keep Claude from reading a file named in a message, switched off. */
  readonly brokenFileBlock?: 'setting' | 'rule';
  /**
   * When the sign-in ends, as Claude Code gives it in its status. Any text, so that a test can give one that can't be read.
   * Claude Code 2.1.351 gave a date and time in ISO form for a Pro sign-in, and none for an API key.
   */
  readonly loginExpiresAt?: unknown;
}

/**
 * How Claude Code 2.1.351 failed, seen on 22 December 2026 against a stand-in for Anthropic's service, with a key that
 * works nowhere. Two could only be copied from the program's own text, because they need a real plan or sign-in:
 * signInEnded and usageLimit.
 *
 * notSignedIn: no sign-in at all. keyRefused: Anthropic refused the API key, after 10 tries. noCredit: the account has no
 * credit left. usageLimit: a subscription's plan is used up until its reset time. rateLimit: too many requests for an
 * API key, after 10 tries. busy: Anthropic stayed overloaded, after 10 tries. tooLong: the conversation doesn't fit any
 * more. cutOff: every reply was cut at its length limit, after Claude Code carried on by itself 3 times.
 */
export type Failure =
  | 'notSignedIn'
  | 'signInEnded'
  | 'keyRefused'
  | 'noCredit'
  | 'usageLimit'
  | 'rateLimit'
  | 'busy'
  | 'tooLong'
  | 'cutOff';

/**
 * One thing that happens during a reply. A text that is still open at the end, or before a search, is finished first.
 *
 * write: the next piece of text. search: one web search. hold: waits for `goOn`, or for an interrupt.
 * retry: Claude Code tries to reach Anthropic again, counted from 1 in each reply. An open text starts over.
 * error: Claude gives up with this message, and this mark, "unknown" if there is none, and this reason the request ended,
 * "api_error" if there is none. null stands for a value of a kind SidePiper doesn't expect. fail: Claude fails as the real
 * program does in that case, with its own words, marks and tries. A usage limit can say when it resets, in seconds since
 * 1970. print: a line as it is, or the start of one that never ends. crash: the program ends in the middle.
 * call: one call of a tool from a tool server, such as "read_file", and a wait for its result. If the user said no to it
 * and there is `whenRefused`, Claude writes that and the reply ends there, as Claude is told to. calls: several at once.
 * skill: Claude uses a skill by itself, with the tool that Claude Code has for it. With "saying", in one line with a text.
 */
export type Step =
  | { readonly write: string }
  | { readonly search: string }
  | { readonly call: ToolCall; readonly whenRefused?: string }
  | { readonly calls: readonly ToolCall[] }
  | { readonly skill: string; readonly saying?: string }
  | { readonly error: string; readonly mark?: string | null; readonly reason?: string | null }
  | { readonly fail: Failure; readonly resetsAt?: number }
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
  readonly mark: Mark;
  readonly args: readonly string[];
}

/** One question that Claude would have sent to Anthropic. */
export interface Asked {
  readonly model: string;
  /** As the real one decides: the variable of the server wins over the argument. Null when neither says anything. */
  readonly effort: string | null;
  /** Everything Claude still knew, oldest first, such as "user: Hello" and "assistant: Hi". */
  readonly known: readonly string[];
}
