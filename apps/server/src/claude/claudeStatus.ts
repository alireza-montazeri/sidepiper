import type { Billing, ClaudeStatus, SignInEnds } from '@sidepiper/protocol';
import * as z from 'zod';
import { parseJson } from '../parseJson';
import { askClaude } from './askClaude';
import type { ClaudeProgram } from './claudeProgram';

/** A small server can need a few seconds to start Claude for the first time. */
const TIME_LIMIT_MS = 10_000;

/** Short, so that a new sign-in shows up soon. */
const KEEP_RESULT_MS = 10_000;

/** Claude Code's own words name two dates this far apart, and `loginExpiresAt` is the later one (DESIGN section 11). */
const END_RANGE_MS = 3 * 24 * 60 * 60 * 1000;

/** The only fields taken from Claude's answer. It also holds the account's email, organisation and folders. */
const SignInSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string(),
  subscriptionType: z.string().nullish(),
  // Not in Claude Code's documentation, so it may change or go. A date without a time would be guessed at, so it doesn't count.
  loginExpiresAt: z.iso.datetime({ offset: true }).optional().catch(undefined),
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
  const ends = endsOf(signIn.data.loginExpiresAt);
  return { state: 'signedIn', version, billing: billingOf(signIn.data), ...(ends && { signInEnds: ends }) };
}

function endsOf(loginExpiresAt: string | undefined): SignInEnds | undefined {
  if (loginExpiresAt === undefined) return undefined;
  const latest = Date.parse(loginExpiresAt);
  return { earliest: latest - END_RANGE_MS, latest };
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
