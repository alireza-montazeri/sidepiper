import { WITHOUT_SETTINGS } from './claudeProgram';

const CHAT_INSTRUCTIONS = `You are the assistant inside SidePiper, a side panel in the user's VS Code. This is a general chat.
You run on a server. The working folder and the system you are told about belong to that server, not to the user.
You cannot see or change the user's files here. Searching the web is the only thing you can do besides answering.
The user may not be a programmer, so explain things in plain language.`;

/** The only tools Claude gets in a chat. */
export const CHAT_TOOLS = ['WebSearch'];

/**
 * Claude Code replaces "@some/file" in a message with that file from this server, so anyone with the access key could read
 * the owner's files, the Claude sign-in included. This rule and the first setting below each stop that alone, in case an
 * update breaks the other. The rule has to be one: "--disallowedTools Read" doesn't cover files named in a message.
 */
const NO_FILES = JSON.stringify({ permissions: { deny: ['Read'] } });

export const CONVERSATION_ENVIRONMENT = {
  CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
  // Otherwise Claude is told to keep notes in files, which it has no way to do here.
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  // The owner's own CLAUDE.md would tell a stranger with the key about the owner. "--setting-sources" already keeps it
  // out; this is the second lock, in case an update changes that.
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
};

export interface ConversationStart {
  readonly id: string;
  readonly model: string;
  /** Whether Claude Code has a conversation with this ID. Saying it wrong either way makes it refuse to start. */
  readonly isKnown: boolean;
}

/** How to start Claude for one conversation. It stays open, takes one message per line, and reports what it does as JSON. */
export function conversationArguments({ id, model, isKnown }: ConversationStart): string[] {
  return [
    ...WITHOUT_SETTINGS,
    '-p',
    ...['--input-format', 'stream-json'],
    ...['--output-format', 'stream-json'],
    '--verbose',
    '--include-partial-messages',
    ...['--tools', CHAT_TOOLS.join(',')],
    // Asking first is not possible here, so without this every search would be refused.
    ...['--allowedTools', CHAT_TOOLS.join(',')],
    '--strict-mcp-config',
    ...['--settings', NO_FILES],
    // The second lock on commands. Alone it isn't enough: Claude would never see a message that looks like one.
    '--disable-slash-commands',
    ...['--model', model],
    ...['--append-system-prompt', CHAT_INSTRUCTIONS],
    ...[isKnown ? '--resume' : '--session-id', id],
  ];
}
