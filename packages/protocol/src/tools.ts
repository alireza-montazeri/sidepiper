import * as z from 'zod';
import { MissingProgramSchema, StepOutcomeSchema } from './session';

/**
 * The name Claude Code knows SidePiper's tools by, so they are called "mcp__sidepiper__read_file" and so on. Not
 * "workspace": Claude Code reserves that name and skips such a server without a word.
 */
export const TOOL_SERVER = 'sidepiper';

/**
 * Characters in one tool result, notes included, as JavaScript counts them. Claude Code saves a result of more than
 * 50,000 to a file on the server and tells Claude to open it there, which it can't. This leaves room for what Claude Code
 * adds around it.
 */
export const MAX_TOOL_RESULT_LENGTH = 45_000;

/** The largest file Claude can read, search or write, in bytes. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * One message from Claude to its tool server. The largest is a whole file to write. JSON makes two bytes of each line
 * break, tab and quote, so it can be twice as long there. The rest is room for everything around it.
 */
export const MAX_CLAUDE_MESSAGE_BYTES = 2 * MAX_FILE_BYTES + 1024 * 1024;

/** No real path in a project comes near this. */
const MAX_PATH_LENGTH = 1_000;

const FileSchema = z.string().max(MAX_PATH_LENGTH).describe('The file, relative to the project folder, such as "src/index.html".');

/** The extension counts the bytes of the whole file. No text that is longer than this can fit. */
const TextSchema = z.string().max(MAX_FILE_BYTES);

const FolderSchema = z
  .string()
  .max(MAX_PATH_LENGTH)
  .optional()
  .describe('A folder, relative to the project folder, such as "src". Leave it out for the whole project.');

export const ListFilesSchema = z.strictObject({ path: FolderSchema });

export const ReadFileSchema = z.strictObject({
  path: FileSchema,
  start_line: z.int().min(1).optional().describe('The first line to return. Default 1.'),
  line_count: z.int().min(1).optional().describe('The most lines to return. Leave it out for as many as fit in one answer.'),
});

export const SearchTextSchema = z.strictObject({
  text: z.string().min(1).max(MAX_PATH_LENGTH).describe('The text to find. Plain text, not a pattern. Upper and lower case count the same.'),
  path: FolderSchema,
});

export const WriteFileSchema = z.strictObject({
  path: FileSchema,
  content: TextSchema.describe('Everything the file should hold afterwards.'),
});

export const EditFileSchema = z.strictObject({
  path: FileSchema,
  old_text: TextSchema.min(1).describe('The text to replace, exactly as it is in the file, without the line numbers that read_file adds.'),
  new_text: TextSchema.describe('The text to put there instead. Empty to remove it.'),
  replace_all: z.boolean().optional().describe('Replace it everywhere in the file. Otherwise it must occur exactly once.'),
});

export const DeleteFileSchema = z.strictObject({ path: FileSchema });

/**
 * The longest command, in characters as JavaScript counts them. The user reads all of it on the card before it runs, so a
 * longer one belongs in a script file. Windows itself takes about four times as much.
 */
export const MAX_COMMAND_LENGTH = 2_000;

/** How long a command may take, in seconds, unless Claude asks for another limit up to the longest. */
export const DEFAULT_COMMAND_SECONDS = 180;
export const MAX_COMMAND_SECONDS = 900;

/** The longest address check_url takes. */
const MAX_URL_LENGTH = 2_000;

const CommandSchema = z
  .string()
  .min(1)
  .max(MAX_COMMAND_LENGTH)
  .describe('One line, exactly as it should run. Join several steps with &&, or put them in a script file and run that.');

const AppIdSchema = z.string().max(100).describe('The ID that start_app gave the app, such as "app-1".');

export const RunCommandSchema = z.strictObject({
  command: CommandSchema,
  timeout_seconds: z
    .int()
    .min(1)
    .max(MAX_COMMAND_SECONDS)
    .optional()
    .describe(`Stop it after this many seconds. Default ${String(DEFAULT_COMMAND_SECONDS)}, at most ${String(MAX_COMMAND_SECONDS)}.`),
});

export const StartAppSchema = z.strictObject({ command: CommandSchema });

export const ReadAppOutputSchema = z.strictObject({ app_id: AppIdSchema });

export const StopAppSchema = z.strictObject({ app_id: AppIdSchema });

export const CheckUrlSchema = z.strictObject({
  url: z.string().max(MAX_URL_LENGTH).describe('An address of an app that start_app started, such as "http://localhost:5173/about".'),
});

export const TOOL_NAMES = [
  'list_files',
  'read_file',
  'search_text',
  'write_file',
  'edit_file',
  'delete_file',
  'run_command',
  'start_app',
  'read_app_output',
  'stop_app',
  'check_url',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface Tool {
  readonly description: string;
  readonly args: z.ZodObject;
  /** False if it changes something. Claude Code then makes one call at a time in a conversation. */
  readonly onlyReads: boolean;
}

/**
 * Claude's tools for the project on the user's computer. The server offers exactly these to Claude, and the extension
 * checks every call against them.
 */
export const TOOLS: Readonly<Record<ToolName, Tool>> = {
  list_files: {
    description:
      "List the files and folders in the user's project. Shows the top level first, then deeper levels as far as there is room, and says what was left out.",
    args: ListFilesSchema,
    onlyReads: true,
  },
  read_file: {
    description: "Read a text file in the user's project. A long file comes in parts, and the answer says how to read the next one.",
    args: ReadFileSchema,
    onlyReads: true,
  },
  search_text: {
    description: "Find text in the files of the user's project. Shows each line that has it, with the file and line number.",
    args: SearchTextSchema,
    onlyReads: true,
  },
  write_file: {
    description:
      "Create a text file in the user's project, with its folders, or replace everything in one. To replace a file, read all of it first. For a small change, use edit_file instead.",
    args: WriteFileSchema,
    onlyReads: false,
  },
  edit_file: {
    description: "Replace one piece of text in a file of the user's project. Everything else in the file stays as it is.",
    args: EditFileSchema,
    onlyReads: false,
  },
  delete_file: {
    description: "Delete one file from the user's project. The user is asked first, unless they turned on Auto mode.",
    args: DeleteFileSchema,
    onlyReads: false,
  },
  run_command: {
    description:
      "Run a command in the project folder on the user's computer, and wait until it has finished. The user sees the exact command and is asked first, unless they turned on Auto mode. Returns how it ended and the end of what it printed. Nobody can answer a question it asks, so use options that don't ask. For something that keeps running, such as a web server, use start_app instead.",
    args: RunCommandSchema,
    onlyReads: false,
  },
  start_app: {
    description:
      "Start something that keeps running in the project folder on the user's computer, such as a web server for the project. The user sees the exact command and is asked first, unless they turned on Auto mode. Returns the app's ID, its address once it listens, and what it printed so far. It keeps running after your answer, until you or the user stop it.",
    args: StartAppSchema,
    onlyReads: false,
  },
  read_app_output: {
    description: 'Read whether an app that start_app started is still running, its address, and the end of what it printed.',
    args: ReadAppOutputSchema,
    onlyReads: true,
  },
  stop_app: {
    description: 'Stop an app that start_app started, with everything it started. Answers once it has ended.',
    args: StopAppSchema,
    onlyReads: false,
  },
  check_url: {
    description:
      'Load a page from an app that start_app started, to see whether it works. Returns the status and the beginning of the page as text: no pictures, styles or scripts. Only http://localhost and http://127.0.0.1, on a port the app listens on. Redirects are reported, not followed.',
    args: CheckUrlSchema,
    onlyReads: true,
  },
};

export function isToolName(name: string): name is ToolName {
  return TOOL_NAMES.some((known) => known === name);
}

/** What one call ended with, from the extension. It counts only for the call the server is still waiting for. */
export const ToolResultSchema = z.strictObject({
  sessionId: z.uuid(),
  callId: z.uuid(),
  text: z.string().max(MAX_TOOL_RESULT_LENGTH),
  isError: z.boolean(),
  /** What became of the file, for the step in the history. Left out by tools that only read. */
  outcome: StepOutcomeSchema.optional(),
  /** Carried out or not, nobody knows what came of the call, because VS Code closed meanwhile. The step then says so. */
  interrupted: z.literal(true).optional(),
  /** A command failed because this program isn't installed. A server from before refuses it, so then it goes without. */
  missingProgram: MissingProgramSchema.optional(),
});

export type ToolResult = z.infer<typeof ToolResultSchema>;
