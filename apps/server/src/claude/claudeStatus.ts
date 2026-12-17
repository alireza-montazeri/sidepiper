import type { Billing, ClaudeStatus } from '@sidepiper/protocol';
import * as z from 'zod';
import { askClaude } from './askClaude';
import type { ClaudeProgram } from './claudeProgram';

/** A small server can need a few seconds to start Claude for the first time. */
const TIME_LIMIT_MS = 10_000;

/** Short, so that a new sign-in shows up soon. */
const KEEP_RESULT_MS = 10_000;

/** The only fields taken from Claude's answer. It also holds the account's email, organisation and folders. */
const SignInSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string(),
  subscriptionType: z.string().nullish(),
});

/** Finds out whether Claude is ready to work, without sending it a message. */
export class ClaudeStatusCheck {
  readonly #program: ClaudeProgram;
  readonly #cwd: string;
  readonly #stopped = new AbortController();
  #latest: Promise<ClaudeStatus> | undefined;

  constructor(program: ClaudeProgram, cwd: string) {
    this.#program = program;
    this.#cwd = cwd;
  }

  /** Every check starts Claude twice, so requests that come close together share one. */
  current(): Promise<ClaudeStatus> {
    if (this.#latest) return this.#latest;
    const check = this.#check();
    const forgetSoon = () => {
      setTimeout(() => {
        this.#latest = undefined;
      }, KEEP_RESULT_MS).unref();
    };
    check.then(forgetSoon, forgetSoon);
    this.#latest = check;
    return check;
  }

  /** Ends a check that is still running, so that no Claude outlives the server. */
  stop(): void {
    this.#stopped.abort();
  }

  async #check(): Promise<ClaudeStatus> {
    const limit = new AbortController();
    const timer = setTimeout(() => {
      limit.abort();
    }, TIME_LIMIT_MS);
    const signal = AbortSignal.any([limit.signal, this.#stopped.signal]);
    const ask = (...question: string[]) => askClaude(this.#program, question, { cwd: this.#cwd, signal });
    try {
      const [version, signIn] = await Promise.all([ask('--version'), ask('auth', 'status')]);
      return signIn.installed ? describe(version.output, signIn.output) : { state: 'notInstalled' };
    } finally {
      clearTimeout(timer);
    }
  }
}

function describe(versionOutput: string, signInOutput: string): ClaudeStatus {
  const version = /^\d+\.\d+\.\d+/.exec(versionOutput)?.[0] ?? null;
  const signIn = SignInSchema.safeParse(parseJson(signInOutput));
  if (!signIn.success) return { state: 'unknown', version };
  if (!signIn.data.loggedIn) return { state: 'signedOut', version };
  return { state: 'signedIn', version, billing: billingOf(signIn.data) };
}

/** Calls nothing a subscription unless it certainly is one: a wrong guess would hide what the owner pays. */
function billingOf({ authMethod, subscriptionType }: z.infer<typeof SignInSchema>): Billing {
  switch (authMethod) {
    case 'claude.ai':
      return subscriptionType ? 'subscription' : 'other';
    case 'api_key':
    case 'api_key_helper':
      return 'apiKey';
    default:
      return 'other';
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
