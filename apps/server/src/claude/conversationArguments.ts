import { TOOL_NAMES, TOOL_SERVER, type ComputerSystem, type ProjectEnvironment, type SessionMode } from '@sidepiper/protocol';
import { WITHOUT_SETTINGS } from './claudeProgram';

const CHAT_INSTRUCTIONS = `You are the assistant inside SidePiper, a side panel in the user's VS Code. This is a general chat.
You run on a server. The working folder and the system you are told about belong to that server, not to the user.
You cannot see or change the user's files here. Searching the web is the only thing you can do besides answering.
The user may not be a programmer, so explain things in plain language.`;

/** The only tools Claude gets in a chat. */
const CHAT_TOOLS = ['WebSearch'];

/** SidePiper's own tools, which Claude gets in Code mode too. */
const PROJECT_TOOLS = TOOL_NAMES.map((name) => ({ name, reportedAs: `mcp__${TOOL_SERVER}__${name}` }));

/**
 * How the tools that Claude Code reports differ from the ones it should have. Web search may be missing, because not
 * every account has it, and Claude can answer without it. In Code mode none of SidePiper's own tools may be.
 */
export function compareTools(mode: SessionMode, reported: readonly string[]): { missing: string[]; unexpected: string[] } {
  const project = mode === 'code' ? PROJECT_TOOLS : [];
  return {
    missing: project.filter(({ reportedAs }) => !reported.includes(reportedAs)).map(({ name }) => name),
    unexpected: reported.filter((tool) => !CHAT_TOOLS.includes(tool) && !project.some(({ reportedAs }) => reportedAs === tool)),
  };
}

const SYSTEM_NAMES: Record<ComputerSystem, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  other: 'a system that SidePiper doesn\'t know',
};

/** Claude Code tells Claude that its own folder on the server is the user's work, and describes the server. Both are wrong here. */
function codeInstructions({ system }: ProjectEnvironment): string {
  return `You are the assistant inside SidePiper, a side panel in the user's VS Code. This is the Code tab, about the project that is open there.
You run on a server, but the project is on the user's own computer, which runs ${SYSTEM_NAMES[system]}. The working folder and the system you are told about belong to the server. That folder is not the project.
You can only reach the project with the tools ${TOOL_NAMES.join(', ')}. Paths are relative to the project folder, with "/" between folders.
You can read, create, change and delete files. For a small change use edit_file, not write_file. The user sees every change and can undo it.
You can't run anything: no commands, no programs, no tests. If something has to be run, tell the user step by step what to do, and don't say that you tested it.
Some changes ask the user first. If the user says no, that is final: don't try it again or another way. Ask what they would prefer.
If the project has a CLAUDE.md file at the top, read it first: it says how the project wants to be worked on.
Files that usually hold passwords or keys are off limits. Don't try to get around that.
The user may not be a programmer, so explain things in plain language.`;
}

/** What Claude Code reads with "--mcp-config": SidePiper's tool server, with the token of this start of Claude. */
export function toolServerConfig(url: string, token: string): object {
  return {
    mcpServers: {
      [TOOL_SERVER]: {
        type: 'http',
        url,
        headers: { Authorization: `Bearer ${token}` },
        // Loaded from the start, so that Claude doesn't have to look for them first.
        alwaysLoad: true,
        // A call waits for the user's computer, and later for the user's answer. A day is far more than either takes.
        timeout: 24 * 60 * 60 * 1000,
      },
    },
  };
}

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
  // Otherwise Claude Code gives up on a tool call after five minutes without a sign of life, long before a user who is
  // away from the computer can answer.
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0',
  // Claude waits for each call, also if the owner's own settings let long ones go on in the background. It would answer
  // without the result.
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
};

export interface ConversationStart {
  readonly id: string;
  readonly model: string;
  /** Whether Claude Code has a conversation with this ID. Saying it wrong either way makes it refuse to start. */
  readonly isKnown: boolean;
  /** Only in Code mode: the file that names the tool server, and what Claude is told about the user's computer. */
  readonly code?: { readonly configFile: string; readonly env: ProjectEnvironment };
}

/** How to start Claude for one conversation. It stays open, takes one message per line, and reports what it does as JSON. */
export function conversationArguments({ id, model, isKnown, code }: ConversationStart): string[] {
  return [
    ...WITHOUT_SETTINGS,
    '-p',
    ...['--input-format', 'stream-json'],
    ...['--output-format', 'stream-json'],
    '--verbose',
    '--include-partial-messages',
    // Only Claude Code's own tools. Those of the tool server come from the file below.
    ...['--tools', CHAT_TOOLS.join(',')],
    // Asking first is not possible here, so without this every search would be refused. Tools of the user's computer ask
    // there, next to what they do.
    ...['--allowedTools', [...CHAT_TOOLS, ...(code ? [`mcp__${TOOL_SERVER}`] : [])].join(',')],
    '--strict-mcp-config',
    ...(code ? ['--mcp-config', code.configFile] : []),
    ...['--settings', NO_FILES],
    // The second lock on commands. Alone it isn't enough: Claude would never see a message that looks like one.
    '--disable-slash-commands',
    ...['--model', model],
    ...['--append-system-prompt', code ? codeInstructions(code.env) : CHAT_INSTRUCTIONS],
    ...[isKnown ? '--resume' : '--session-id', id],
  ];
}
