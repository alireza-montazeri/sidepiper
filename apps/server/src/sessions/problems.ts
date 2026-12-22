/** What the user reads when a request fails, apart from Claude's own messages. Each one says what to do next. */

import type { ClaudeEnding } from '../claude/claudeProcess';

export const LOST_CLAUDE: Record<ClaudeEnding['how'], string> = {
  missing:
    "Claude Code isn't installed on the server, or the server can't find it. Ask whoever set up the server to install it there and sign in, then send your message again.",
  notStarted: "The server couldn't start Claude. Ask whoever set up the server to look at what it printed, then send your message again.",
  ended:
    'Claude stopped unexpectedly. Send your message again. If this keeps happening, ask whoever set up the server to look at what it printed.',
};

export const UNREADABLE =
  "The server couldn't understand what Claude answered. Send your message again. If this keeps happening, ask whoever set up the server to update SidePiper there, because Claude Code may be too new for it.";

/** Claude Code gave up, and only said why in a way that means nothing to the user. */
export const GAVE_UP =
  "Claude couldn't finish this reply, and didn't say why. Send your message again. If this keeps happening, start a new conversation.";

/** For each conversation that was working when the server stopped, whether it was asked to stop or crashed. */
export const RESTARTED = 'The server restarted. Send your message again.';

/** Not a failure: the user asked for it. */
export const STOPPED = 'Stopped.';

/** Not a failure: the request goes on. */
export const FORGOTTEN =
  'Claude no longer remembers this conversation. You can still read it here, but if something from before matters, tell it again.';

export function unexpectedTools(tools: readonly string[]): string {
  return (
    `Claude was stopped, because on the server it has tools that it shouldn't have: ${tools.join(', ')}. ` +
    'Ask whoever set up the server to check the Claude Code settings there, then send your message again.'
  );
}

/** Claude Code says nothing about this. Claude would answer without having seen the project. */
export function missingTools(tools: readonly string[]): string {
  return (
    `Claude was stopped, because it started without the tools it needs to work on your project: ${tools.join(', ')}. ` +
    'Send your message again. If this keeps happening, ask whoever set up the server to look at what it printed.'
  );
}

/** Claude Code's own words for a model the account can't use tell the user to run a command they can't run here. */
const REFUSED_MODEL = /issue with the selected model/i;

/** Claude Code takes the picture out and says so as if Claude had written it, with a code. */
const REFUSED_PICTURE = /image .*could not be processed/i;

/** Claude's message when a request fails, unless SidePiper can say it more plainly. */
export function inPlainWords(said: string, model: string): string {
  if (said.trim() === '') return GAVE_UP;
  if (REFUSED_MODEL.test(said)) {
    return `Claude can't use the model "${model}" with the account on the server. It may not exist, or the account may not include it. Choose another model, then send your message again.`;
  }
  if (REFUSED_PICTURE.test(said)) {
    return "Claude couldn't look at a picture you sent, so it was left out. Try another picture, or a screenshot of it, then send your message again.";
  }
  return said;
}
