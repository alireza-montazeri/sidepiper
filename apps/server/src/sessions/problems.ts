/** What the user reads when a request fails, apart from Claude's own messages. Each one says what to do next. */

export const CRASHED =
  'Claude stopped unexpectedly. Send your message again. If this keeps happening, ask whoever set up the server to look at what it printed.';

/** Not a failure: the user asked for it. */
export const STOPPED = 'Stopped.';

/** Not a failure: the request goes on. */
export const FORGOTTEN =
  'Claude no longer remembers this conversation. You can still read it here, but if something from before matters, tell it again.';

export function unexpectedTools(tools: readonly string[]): string {
  return (
    `Claude was stopped, because on the server it has tools that it shouldn't have in a chat: ${tools.join(', ')}. ` +
    'Ask whoever set up the server to check the Claude Code settings there, then send your message again.'
  );
}
