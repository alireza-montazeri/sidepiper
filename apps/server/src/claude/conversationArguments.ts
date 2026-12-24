import { TOOL_NAMES, TOOL_SERVER, TOOLS, type ComputerSystem, type ProjectEnvironment, type SessionMode, type ToolName } from '@sidepiper/protocol';
import { WITHOUT_SETTINGS } from './claudeProgram';
import { DEFAULT_EFFORT, type Choice } from './models';
import { READ_SKILL_FILE } from './skillFiles';
import { listForClaude, ONLY_BY_USER, type SkillSet } from './skillSet';

const CHAT_INSTRUCTIONS = `You are the assistant inside SidePiper, a side panel in the user's VS Code. This is a general chat.
You run on a server. The working folder and the system you are told about belong to that server, not to the user.
You cannot see or change the user's files here. Searching the web is the only thing you can do besides answering.
The user may not be a programmer, so explain things in plain language.`;

/** The only tools Claude gets in a chat. */
const CHAT_TOOLS = ['WebSearch'];

/** What Claude also has where there are skills (D-128): Claude Code's tool that loads one, and SidePiper's that reads its files. */
export const LOAD_SKILL = 'Skill';
const SKILL_TOOLS = [LOAD_SKILL, `mcp__${TOOL_SERVER}__${READ_SKILL_FILE}`];

/** SidePiper's own tools, which Claude gets in Code mode too. */
const PROJECT_TOOLS = TOOL_NAMES.map((name) => ({ name, reportedAs: `mcp__${TOOL_SERVER}__${name}` }));

/** SidePiper's own name of a tool that Claude Code reports. Undefined for any other tool. */
export function projectTool(reported: string): ToolName | undefined {
  return PROJECT_TOOLS.find(({ reportedAs }) => reportedAs === reported)?.name;
}

/**
 * How the tools that Claude Code reports differ from the ones it should have. Web search may be missing, because not
 * every account has it, and Claude can answer without it. In Code mode none of SidePiper's own tools may be.
 */
export function compareTools(mode: SessionMode, hasSkills: boolean, reported: readonly string[]): { missing: string[]; unexpected: string[] } {
  const project = mode === 'code' ? PROJECT_TOOLS : [];
  return {
    missing: project.filter(({ reportedAs }) => !reported.includes(reportedAs)).map(({ name }) => name),
    unexpected: reported.filter((tool) => !CHAT_TOOLS.includes(tool) && !(hasSkills && SKILL_TOOLS.includes(tool)) && !project.some(({ reportedAs }) => reportedAs === tool)),
  };
}

const SYSTEM_NAMES: Record<ComputerSystem, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  other: 'a system that SidePiper doesn\'t know',
};

/** Which shell runs a command on the user's computer, and what that means for how Claude writes one. */
const SHELLS: Record<ComputerSystem, string> = {
  windows:
    'Commands run in cmd.exe, the Command Prompt of Windows, not in PowerShell. Commands such as ls, rm and cat don\'t exist there. A program in the project folder only runs by its path, such as .\\build.cmd.',
  macos: 'Commands run in /bin/sh. A program in the project folder only runs by its path, such as ./build.sh.',
  linux: 'Commands run in /bin/sh. A program in the project folder only runs by its path, such as ./build.sh.',
  other: 'Commands run in /bin/sh. A program in the project folder only runs by its path, such as ./build.sh.',
};

/** Who looks at what Claude wants to do, and what Claude has to do about it. */
const WHO_DECIDES = {
  user: {
    commands: 'The user sees each command exactly as you write it and decides whether it runs, so before you ask, say in plain words what it does and why.',
    refusals: "Some changes and every command ask the user first. If the user says no, that is final: don't try it again or another way. Ask what they would prefer.",
  },
  check: {
    commands:
      'The user turned on Auto mode, so your changes and commands go ahead without anybody seeing them first. Do only what the user asked for, stay in the project folder, and prefer steps that can be undone. Before a command, say in plain words what it does and why.',
    refusals:
      "A safety check looks at each change and command, and can stop it. Then don't try it again or another way. Tell the user what was stopped and why, and that they can choose Auto accept below the message box to decide about it themselves. SidePiper may still ask the user about something. If they say no, that is final too.",
  },
} as const;

/** Claude Code tells Claude that its own folder on the server is the user's work, and describes the server. Both are wrong here. */
function codeInstructions({ env: { system }, isAutoMode, skills }: CodeStart): string {
  const { commands, refusals } = WHO_DECIDES[isAutoMode ? 'check' : 'user'];
  return `You are the assistant inside SidePiper, a side panel in the user's VS Code. This is the Code tab, about the project that is open there.
You run on a server, but the project is on the user's own computer, which runs ${SYSTEM_NAMES[system]}. The working folder and the system you are told about belong to the server. That folder is not the project.
You can only reach the project with the tools ${TOOL_NAMES.join(', ')}. Paths are relative to the project folder, with "/" between folders.
You can read, create, change and delete files. For a small change use edit_file, not write_file. The user sees every change and can undo it.
You can run commands in the project folder with run_command, and start something that keeps running, such as a web server, with start_app. ${SHELLS[system]}
${commands} A command has to be one line: join steps with &&, or write a script file and run that.
Nobody can answer a command that asks a question, so use options that don't ask, such as --yes. Let apps listen on this computer only, on localhost or 127.0.0.1, not on the whole network.
check_url loads a page of an app you started and gives you its text, without pictures, styles or scripts. Undo doesn't cover what a command did, so be careful with commands that delete or change files.
If a program such as node, npm or python isn't installed, don't try to install it yourself. Tell the user what to install and where to get it, and that VS Code has to be closed completely and opened again afterwards.
${refusals}
If the project has a CLAUDE.md file at the top, read it first: it says how the project wants to be worked on.
Files that usually hold passwords or keys are off limits. Don't try to get around that.
The user may not be a programmer, so explain things in plain language.${skills ? skillInstructions(skills) : ''}`;
}

/** Claude Code doesn't tell Claude which skills there are when it starts like this, and skills are written for a terminal. */
function skillInstructions(skills: SkillSet): string {
  return `

A skill is a set of instructions for one kind of work. If the user asks for something that one of these is for, load it first with the ${LOAD_SKILL} tool, then follow it:
${listForClaude(skills)}
The user can also start a skill, by typing "/" and its name. Skills are written for a terminal, so for what they say about files, commands and apps use the tools above. All rules above still count.
The files of a skill are on the server, in the folder that the skill names as its own. Read them with ${READ_SKILL_FILE}. Its scripts can't run, because the project is on another computer. There are no agents or other helpers here, so do yourself what a skill wants to hand to one.`;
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
const NO_FILES = { permissions: { deny: ['Read'] } };

/** For Claude Code's check, which otherwise takes its own folder on the server for the project. Its own rules stay as they are. */
const AUTO_MODE = {
  autoMode: {
    environment: [
      '$defaults',
      `The tools whose names start with mcp__${TOOL_SERVER}__ don't work on this server. They work on the user's own computer, in the project folder that is open in their VS Code. Paths are relative to that folder. run_command and start_app run there with all the rights of the user, outside any sandbox, and next to their personal files.`,
    ],
  },
};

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

/** Claude Code would run the hooks of a plugin, and the commands in the text of a skill, on this server. */
function skillSettings({ switchedOff }: SkillSet): object {
  return {
    disableAllHooks: true,
    disableSkillShellExecution: true,
    skillOverrides: { ...Object.fromEntries(switchedOff.map((name) => [name, 'off'])), [ONLY_BY_USER]: 'user-invocable-only' },
  };
}

function pluginArguments(plugins: readonly string[]): string[] {
  return plugins.flatMap((folder) => ['--plugin-dir', folder]);
}

/** How to start Claude only to ask which skills it has with these plugins. */
export function skillListArguments(plugins: readonly string[]): string[] {
  return [
    ...WITHOUT_SETTINGS,
    '-p',
    ...['--input-format', 'stream-json'],
    ...['--output-format', 'stream-json'],
    '--verbose',
    ...['--tools', LOAD_SKILL],
    '--strict-mcp-config',
    ...['--settings', JSON.stringify({ ...NO_FILES, disableAllHooks: true, disableSkillShellExecution: true })],
    '--no-session-persistence',
    ...pluginArguments(plugins),
  ];
}

/** An effort in the environment of the server would win over the one the user chose. */
export function effortEnvironment({ effort }: Choice): NodeJS.ProcessEnv {
  return effort === DEFAULT_EFFORT ? {} : { CLAUDE_CODE_EFFORT_LEVEL: undefined };
}

export interface ConversationStart extends Choice {
  readonly id: string;
  /** Whether Claude Code has a conversation with this ID. Saying it wrong either way makes it refuse to start. */
  readonly isKnown: boolean;
  /** Only in Code mode: the file that names the tool server, and what Claude is told about the user's computer. */
  readonly code?: CodeStart;
}

export interface CodeStart {
  readonly configFile: string;
  readonly env: ProjectEnvironment;
  /** Claude Code's own check decides, instead of the user. */
  readonly isAutoMode: boolean;
  /** Undefined if this Claude Code can't say which it has. */
  readonly skills: SkillSet | undefined;
}

/** Claude Code's check doesn't look at a tool that a rule allows. In Auto mode that is right only for those that change nothing. */
function allowedBeforehand({ isAutoMode, skills }: CodeStart): string[] {
  const ofSkills = (skills?.offered ?? []).filter(({ name }) => name !== ONLY_BY_USER).map(({ command }) => `${LOAD_SKILL}(${command})`);
  if (!isAutoMode) return [`mcp__${TOOL_SERVER}`, ...ofSkills];
  const reading = PROJECT_TOOLS.filter(({ name }) => TOOLS[name].onlyReads).map(({ reportedAs }) => reportedAs);
  return [...reading, ...(skills ? SKILL_TOOLS.slice(1) : []), ...ofSkills];
}

/** How to start Claude for one conversation. It stays open, takes one message per line, and reports what it does as JSON. */
export function conversationArguments({ id, model, effort, isKnown, code }: ConversationStart): string[] {
  const skills = code?.skills;
  const settings = { ...NO_FILES, ...(code?.isAutoMode && AUTO_MODE), ...(skills && skillSettings(skills)) };
  return [
    ...WITHOUT_SETTINGS,
    '-p',
    ...['--input-format', 'stream-json'],
    ...['--output-format', 'stream-json'],
    '--verbose',
    '--include-partial-messages',
    // Only Claude Code's own tools. Those of the tool server come from the file below.
    ...['--tools', [...CHAT_TOOLS, ...(skills ? [LOAD_SKILL] : [])].join(',')],
    // Asking first is not possible here, so without this every search would be refused. Tools of the user's computer ask
    // there, next to what they do.
    ...['--allowedTools', [...CHAT_TOOLS, ...(code ? allowedBeforehand(code) : [])].join(',')],
    ...(code?.isAutoMode ? ['--permission-mode', 'auto'] : []),
    '--strict-mcp-config',
    ...(code ? ['--mcp-config', code.configFile] : []),
    ...['--settings', JSON.stringify(settings)],
    // The second lock on commands. Alone it isn't enough: Claude would never see a message that looks like one. It would
    // take the skills away too.
    ...(skills ? pluginArguments(skills.plugins) : ['--disable-slash-commands']),
    ...['--model', model],
    ...(effort === DEFAULT_EFFORT ? [] : ['--effort', effort]),
    ...['--append-system-prompt', code ? codeInstructions(code) : CHAT_INSTRUCTIONS],
    ...[isKnown ? '--resume' : '--session-id', id],
  ];
}
