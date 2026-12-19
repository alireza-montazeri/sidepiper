import * as z from 'zod';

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

/** The largest file Claude can read or search, in bytes. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** No real path in a project comes near this. */
const MAX_PATH_LENGTH = 1_000;

const FolderSchema = z
  .string()
  .max(MAX_PATH_LENGTH)
  .optional()
  .describe('A folder, relative to the project folder, such as "src". Leave it out for the whole project.');

export const ListFilesSchema = z.strictObject({ path: FolderSchema });

export const ReadFileSchema = z.strictObject({
  path: z.string().max(MAX_PATH_LENGTH).describe('The file, relative to the project folder, such as "src/index.html".'),
  start_line: z.int().min(1).optional().describe('The first line to return. Default 1.'),
  line_count: z.int().min(1).optional().describe('The most lines to return. Leave it out for as many as fit in one answer.'),
});

export const SearchTextSchema = z.strictObject({
  text: z.string().min(1).max(MAX_PATH_LENGTH).describe('The text to find. Plain text, not a pattern. Upper and lower case count the same.'),
  path: FolderSchema,
});

export const TOOL_NAMES = ['list_files', 'read_file', 'search_text'] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface Tool {
  readonly description: string;
  readonly args: z.ZodObject;
}

/**
 * Claude's tools for the project on the user's computer. The server offers exactly these to Claude, and the extension
 * checks every call against them. All of them only read, so Claude Code may call several at once.
 */
export const TOOLS: Readonly<Record<ToolName, Tool>> = {
  list_files: {
    description:
      "List the files and folders in the user's project. Shows the top level first, then deeper levels as far as there is room, and says what was left out.",
    args: ListFilesSchema,
  },
  read_file: {
    description: "Read a text file in the user's project. A long file comes in parts, and the answer says how to read the next one.",
    args: ReadFileSchema,
  },
  search_text: {
    description: "Find text in the files of the user's project. Shows each line that has it, with the file and line number.",
    args: SearchTextSchema,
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
});

export type ToolResult = z.infer<typeof ToolResultSchema>;
