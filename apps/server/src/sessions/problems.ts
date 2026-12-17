/** What the user reads when a request fails, apart from Claude's own messages. Each one says what to do next. */

export function unexpectedTools(tools: readonly string[]): string {
  return (
    `Claude was stopped, because on the server it has tools that it shouldn't have in a chat: ${tools.join(', ')}. ` +
    'Ask whoever set up the server to check the Claude Code settings there, then send your message again.'
  );
}
