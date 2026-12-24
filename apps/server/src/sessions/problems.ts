/** What the user reads when a request fails. Each one says what happened, who has to act, and what to do next. */

import { MAX_SAID_LENGTH, type ErrorItem } from '@sidepiper/protocol';
import type { ClaudeEnding } from '../claude/claudeProcess';
import type { ToolOutcome } from '../tools/toolCalls';

export const LOST_CLAUDE: Record<ClaudeEnding['how'], ErrorItem> = {
  missing: {
    kind: 'error',
    text: "Claude Code isn't installed on the server, or the server can't find it. Ask whoever set up the server to install it there and sign in, then send your message again.",
    actor: 'owner',
    cause: 'claudeMissing',
  },
  notStarted: {
    kind: 'error',
    text: "The server couldn't start Claude. Ask whoever set up the server to look at what it printed, then send your message again.",
    actor: 'owner',
    cause: 'claudeNotStarted',
  },
  ended: {
    kind: 'error',
    text: 'Claude stopped unexpectedly. Send your message again. If this keeps happening, ask whoever set up the server to look at what it printed.',
    actor: 'user',
    cause: 'claudeEnded',
  },
};

export const UNREADABLE: ErrorItem = {
  kind: 'error',
  text: "The server couldn't understand what Claude answered. Send your message again. If this keeps happening, ask whoever set up the server to update SidePiper there, because Claude Code may be too new for it.",
  actor: 'user',
  cause: 'unreadable',
};

/** Claude Code gave up, and only said why in a way that means nothing to the user. */
const GAVE_UP: ErrorItem = {
  kind: 'error',
  text: "Claude couldn't finish this reply, and didn't say why. Send your message again. If this keeps happening, start a new conversation.",
  actor: 'user',
  cause: 'gaveUp',
};

/** For each conversation that was working when the server stopped, whether it was asked to stop or crashed. */
export const RESTARTED: ErrorItem = { kind: 'error', text: 'The server restarted. Send your message again.', actor: 'user', cause: 'restarted' };

/** Claude was misled into calling tools without end, or is stuck. The user decides whether it goes on. */
export function tooManySteps(limit: number): ErrorItem {
  return {
    kind: 'error',
    text: `Claude was stopped after ${limit.toLocaleString('en')} steps for one message, the most SidePiper allows. To let it carry on, say "go on". Or tell it what to do instead.`,
    actor: 'user',
    cause: 'tooManySteps',
  };
}

/** What Claude is told for the call that went past the limit. */
export function tooManyStepsCall(limit: number): ToolOutcome {
  return { text: `SidePiper stopped this reply, because it took ${limit.toLocaleString('en')} steps, the most for one message. Stop now. The user can tell you to go on.`, isError: true };
}

/** Not a failure: the user asked for it. */
export const STOPPED = 'Stopped.';

/** Not a failure: the request goes on. */
export const FORGOTTEN =
  'Claude no longer remembers this conversation. You can still read it here, but if something from before matters, tell it again.';

export function unexpectedTools(tools: readonly string[]): ErrorItem {
  return {
    kind: 'error',
    text:
      `Claude was stopped, because on the server it has tools that it shouldn't have: ${tools.join(', ')}. ` +
      'Ask whoever set up the server to check the Claude Code settings there, then send your message again.',
    actor: 'owner',
    cause: 'unexpectedTools',
  };
}

/** Claude Code says nothing about this. Claude would answer without having seen the project. */
export function missingTools(tools: readonly string[]): ErrorItem {
  return {
    kind: 'error',
    text:
      `Claude was stopped, because it started without the tools it needs to work on your project: ${tools.join(', ')}. ` +
      'Send your message again. If this keeps happening, ask whoever set up the server to look at what it printed.',
    actor: 'user',
    cause: 'missingTools',
  };
}

/** Claude Code starts without it when it, the model or the account can't do it. Then every change and command would be refused. */
export const NO_AUTO_MODE: ErrorItem = {
  kind: 'error',
  text:
    "Auto mode isn't available here, so Claude didn't start. The Claude Code on your server may be too old for it, or this model may not have it. " +
    'Choose Auto accept or another model below the message box, then send your message again.',
  actor: 'user',
  cause: 'noAutoMode',
};

/** What Claude Code said and marked when it gave up on a request. */
export interface ClaudeFailure {
  readonly said: string;
  /** Claude Code's mark on Anthropic's answer, if there was one. */
  readonly mark: string | undefined;
  /** Claude Code's name for why the request ended. */
  readonly reason: string | undefined;
  /** Claude uses an API key, rather than a sign-in. */
  readonly usesKey: boolean;
  /** When a plan's usage limit resets, in milliseconds since 1970. */
  readonly resetsAt: number | undefined;
  readonly model: string;
}

/** Claude Code's own words for a model the account can't use tell the user to run a command they can't run here. */
const REFUSED_MODEL = /issue with the selected model/i;

/** Claude Code takes the picture out and says so as if Claude had written it, with a code. */
const REFUSED_PICTURE = /image .*could not be processed/i;

/**
 * SidePiper's words for a failure of Claude's. The kind comes from Claude Code's marks, because its wording changes with
 * every version. Only two cases have no mark of their own, and are recognised by their words. A known mark is enough
 * without any words.
 */
export function inPlainWords({ said, mark, reason, usesKey, resetsAt, model }: ClaudeFailure): ErrorItem {
  const saidNothing = said.trim() === '';
  const failure = (actor: ErrorItem['actor'], cause: ErrorItem['cause'], text: string): ErrorItem => ({
    kind: 'error',
    text,
    actor,
    cause,
    ...(!saidNothing && { said: said.slice(0, MAX_SAID_LENGTH) }),
  });
  if (REFUSED_MODEL.test(said)) {
    return failure('user', 'refusedModel', `Claude can't use the model "${model}" with the account on the server. It may not exist, or the account may not include it. Choose another model, then send your message again.`);
  }
  if (REFUSED_PICTURE.test(said)) {
    return failure('user', 'refusedPicture', "Claude couldn't look at a picture you sent, so it was left out. Try another picture, or a screenshot of it, then send your message again.");
  }
  if (reason === 'prompt_too_long') {
    return failure('user', 'tooLong', 'This conversation has become too long for Claude. Start a new conversation, and tell Claude there what still matters from this one.');
  }
  switch (mark) {
    case 'authentication_failed':
      return usesKey
        ? failure('owner', 'keyRefused', 'Anthropic refused the API key that Claude Code uses on the server. Ask whoever set up the server to check the key, then send your message again.')
        : failure('owner', 'signedOut', "Claude Code on the server isn't signed in, or its sign-in has ended. Ask whoever set up the server to sign it in again, then send your message again.");
    case 'billing_error':
      return failure('owner', 'noCredit', 'The Anthropic account that Claude Code uses on the server has no credit left. Ask whoever set up the server to add credit, then send your message again.');
    case 'rate_limit':
      if (usesKey) {
        return failure('nobody', 'rateLimit', 'Too many requests went to Anthropic with the API key on the server, even after Claude tried again for a few minutes. Wait a few minutes, then send your message again.');
      }
      return { ...failure('nobody', 'usageLimit', "The usage limit of the Claude plan on the server has been reached. Send your message again once it resets."), ...(resetsAt !== undefined && { resetsAt }) };
    case 'server_error':
      return failure('nobody', 'busy', "Anthropic's service is busy or has a problem, and Claude couldn't reach it, even after trying again for a few minutes. Wait a few minutes, then send your message again.");
    case 'max_output_tokens':
      return failure('user', 'cutOff', "Claude's reply became longer than it can write at once, so it was cut off. Ask for a shorter answer, or for one part at a time.");
    default:
      if (saidNothing) return GAVE_UP;
      return failure('user', 'other', "Claude couldn't finish this reply, for a reason SidePiper doesn't know. Send your message again. If this keeps happening, show the details to whoever set up the server.");
  }
}
