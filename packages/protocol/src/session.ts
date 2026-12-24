import * as z from 'zod';
import { MAX_ATTACHMENT_NAME, MAX_ATTACHMENTS, MAX_TIME } from './limits';
import { ProjectIdSchema } from './project';
import { SkillNameSchema } from './skills';

/** Claude Code's own words about a failure, as the server keeps them. They can be long, and only help whoever looks into the problem. */
export const MAX_SAID_LENGTH = 2_000;

/** SidePiper's own words, such as a note or the text of an error: what happened, then what to do. Far longer than any. */
export const MAX_WORDS_LENGTH = 2_000;

/**
 * Words that an honest server keeps short. Longer ones are cut, with a mark, rather than refused, so that the rest still
 * shows. Each limit is in characters as JavaScript counts them.
 */
export function shortText(most: number) {
  return z.string().transform((text) => (text.length > most ? `${text.slice(0, most)}…` : text));
}

/** Milliseconds since 1970, as a date can hold them. */
export const TimeSchema = z.int().min(0).max(MAX_TIME);

/** Cut rather than refused, for the same reason. */
export function shortList<Item extends z.ZodType>(item: Item, most: number) {
  return z.array(item).transform((items) => items.slice(0, most));
}

/** A chat has only web search. In Code mode Claude also has the tools for the project on the user's computer. */
export const SessionModeSchema = z.enum(['chat', 'code']);

/** The system of the user's computer, which Claude is told about in Code mode. */
export const ComputerSystemSchema = z.enum(['windows', 'macos', 'linux', 'other']);

/** What Claude needs to know about the user's computer in Code mode. Fixed when the conversation starts. */
export const ProjectEnvironmentSchema = z.strictObject({ system: ComputerSystemSchema });

/** How the last request ended. "none" means that no request has ended yet. */
export const LastRequestSchema = z.enum(['none', 'completed', 'stopped', 'failed']);

/** One conversation in a list. */
export const SessionSummarySchema = z.object({
  id: z.uuid(),
  /** Taken from the first message, and empty until then. 60 characters as people count them, each of which may be several. */
  title: shortText(1_000),
  mode: SessionModeSchema,
  /** A model's name, such as "claude-haiku-4-5". */
  model: shortText(200),
  /** How hard Claude thinks, such as "high". Missing from a server from before Task 20. */
  effort: shortText(100).optional(),
  status: z.enum(['idle', 'working']),
  lastRequest: LastRequestSchema,
  /** SidePiper's words for how the last request failed, if it did. Missing from a server from before Task 13. */
  problem: shortText(MAX_WORDS_LENGTH).optional(),
  /** While Claude tries to reach Anthropic again: which try this is, of how many at most. */
  retry: z.object({ attempt: z.int().min(1), of: z.int().min(1) }).optional().catch(undefined),
  created: TimeSchema,
  /** When the last request started or ended. */
  updated: TimeSchema,
});

/** The kinds of picture Claude can look at. */
export const PictureTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** What the history keeps of a file that came with a message. Only a picture can be loaded again, with its ID. */
export const AttachedSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('picture'), id: z.uuid(), name: shortText(MAX_ATTACHMENT_NAME), type: PictureTypeSchema, size: z.int().min(0) }),
  z.object({ kind: z.literal('text'), name: shortText(MAX_ATTACHMENT_NAME), size: z.int().min(0) }),
]);

/** "stopped" also covers a step that ended because Claude stopped, or lost its connection. */
export const StepStatusSchema = z.enum(['running', 'done', 'failed', 'stopped']);

/** What a step did to a file, or that the user said no to it. */
export const StepOutcomeSchema = z.enum(['created', 'changed', 'deleted', 'declined']);

/** A program that a command needed and the user's computer doesn't have, of those SidePiper can say what to install for. */
export const MissingProgramSchema = z.enum(['node', 'npm', 'npx', 'python', 'python3', 'py', 'pip', 'pip3']);

/** Who has to do something about a problem: the user, whoever set up the server, or nobody, because it passes by itself. */
export const ActorSchema = z.enum(['user', 'owner', 'nobody']);

/** What made a request fail. Only a name, so that the report for support can say it without anything that was said. */
export const CauseSchema = z.enum([
  // Claude Code's own failures, read from its marks.
  'signedOut',
  'keyRefused',
  'noCredit',
  'usageLimit',
  'rateLimit',
  'busy',
  'tooLong',
  'cutOff',
  'refusedModel',
  'refusedPicture',
  'gaveUp',
  'other',
  // SidePiper's own.
  'claudeMissing',
  'claudeNotStarted',
  'claudeEnded',
  'unreadable',
  'restarted',
  'unexpectedTools',
  'missingTools',
  // Since Task 14.6. An older extension leaves it out and shows the text, which says everything.
  'tooManySteps',
  // Since Task 22, and the same goes for it.
  'noAutoMode',
]);

/** One entry in a conversation, in the order the user saw them. */
export const HistoryItemSchema = z.discriminatedUnion('kind', [
  /** Files are listed in the order Claude got them, before the text. */
  z.object({ kind: z.literal('user'), text: z.string(), attachments: shortList(AttachedSchema, MAX_ATTACHMENTS).optional() }),
  // A reply that uses web search consists of several of these.
  z.object({ kind: z.literal('assistant'), text: z.string() }),
  // Something SidePiper has to say, such as "Stopped.".
  z.object({ kind: z.literal('note'), text: shortText(MAX_WORDS_LENGTH) }),
  /**
   * A request that failed. Everything but the text is new in Task 13, so it is missing in conversations saved before. A
   * value that a newer server adds is left out rather than refuse the whole conversation.
   */
  z.object({
    kind: z.literal('error'),
    /** SidePiper's own words: what happened, then what to do next. All that a server or extension from before has. */
    text: shortText(MAX_WORDS_LENGTH),
    actor: ActorSchema.optional().catch(undefined),
    cause: CauseSchema.optional().catch(undefined),
    /** Claude Code's own words, which can mean little to the user. Shown only when asked for, and never logged. */
    said: shortText(MAX_SAID_LENGTH).optional(),
    /** When a usage limit resets, in milliseconds since 1970. */
    resetsAt: TimeSchema.optional().catch(undefined),
  }),
  /**
   * One use of a tool on the project, such as reading a file. Changes in place as it goes. Never holds what the tool
   * found or wrote, only what it was used on: a path, or the text it searched for.
   */
  z.object({
    kind: z.literal('step'),
    /** A tool's name, such as "read_file". */
    tool: shortText(100),
    /** The server cuts it at 200. */
    target: shortText(1_000),
    status: StepStatusSchema,
    /** Says more than the status. Not a status of its own, because a server from before would then leave out the whole conversation. */
    outcome: StepOutcomeSchema.optional(),
    /**
     * Cut off by a restart of the server or of VS Code before Claude got the result, so it may or may not have been
     * carried out. Always with "stopped", which a server or extension from before shows instead.
     */
    interrupted: z.literal(true).optional(),
    /** The command failed because this program isn't installed. Another one, from a newer server, is left out. */
    missingProgram: MissingProgramSchema.optional().catch(undefined),
    /** Claude Code's own check stopped it in Auto mode, so it never reached the user's computer. Always with "failed". */
    blocked: z.literal(true).optional().catch(undefined),
  }),
]);

const startsAs = {
  project: ProjectIdSchema,
  /** The server's default if it is missing. The same goes for the effort. */
  model: z.string().optional(),
  effort: z.string().optional(),
};

/** Strict, so that something this server can't do is refused instead of quietly left out. The same goes for a message. */
export const StartSessionSchema = z.discriminatedUnion('mode', [
  z.strictObject({ ...startsAs, mode: z.literal('chat') }),
  z.strictObject({ ...startsAs, mode: z.literal('code'), env: ProjectEnvironmentSchema }),
]);

/**
 * A file that goes with a message. The server checks each name and what each file holds, and one that isn't right
 * refuses the whole message.
 */
export const AttachmentSchema = z.discriminatedUnion('kind', [
  /** "data" holds the picture in base64. */
  z.strictObject({ kind: z.literal('picture'), name: z.string(), type: PictureTypeSchema, data: z.string() }),
  /** Already read as text by the extension, whatever encoding the file had. */
  z.strictObject({ kind: z.literal('text'), name: z.string(), text: z.string() }),
]);

export const SendMessageSchema = z
  .strictObject({
    /** May be empty if files are attached. */
    text: z.string(),
    /** Claude gets them before the text, in this order. */
    attachments: z.array(AttachmentSchema).optional(),
    /** Counts from this message on. The conversation keeps its model if this is missing. The same goes for the effort. */
    model: z.string().optional(),
    effort: z.string().optional(),
    /**
     * For what this message asks for, Claude Code's own check looks at each change and command (D-127). Unlike the choices
     * above, it is off if this is missing, so that nobody has it on without knowing. Only in Code.
     */
    autoMode: z.boolean().optional(),
    /** The text starts with "/" and this name of a skill that the server offers (D-128). Without it, that is only text. Only in Code. */
    skill: SkillNameSchema.optional(),
  })
  .refine(({ text, attachments = [] }) => text.trim() !== '' || attachments.length > 0, { error: 'The message is empty. Write something, then send it.' });

/** The answer to starting a conversation, to a message, and to a stop. */
export const SessionAnswerSchema = z.object({ session: SessionSummarySchema });

/** One picture of a conversation, in base64. */
export const PictureAnswerSchema = z.object({ type: PictureTypeSchema, data: z.string() });

/** Everything needed to show a conversation. Events up to and including "rev" are already in it. */
export const SessionHistorySchema = z.object({
  session: SessionSummarySchema,
  history: z.array(HistoryItemSchema),
  /** What Claude has written of the entry that isn't finished yet. */
  partial: z.string(),
  rev: z.int().min(0),
});

export type SessionMode = z.infer<typeof SessionModeSchema>;
export type ComputerSystem = z.infer<typeof ComputerSystemSchema>;
export type ProjectEnvironment = z.infer<typeof ProjectEnvironmentSchema>;
export type StepStatus = z.infer<typeof StepStatusSchema>;
export type StepOutcome = z.infer<typeof StepOutcomeSchema>;
export type MissingProgram = z.infer<typeof MissingProgramSchema>;
export type LastRequest = z.infer<typeof LastRequestSchema>;
export type SessionSummary = z.infer<typeof SessionSummarySchema>;
export type Retry = NonNullable<SessionSummary['retry']>;
export type HistoryItem = z.infer<typeof HistoryItemSchema>;
export type ErrorItem = Extract<HistoryItem, { kind: 'error' }>;
export type Actor = z.infer<typeof ActorSchema>;
export type Cause = z.infer<typeof CauseSchema>;
export type StartSession = z.infer<typeof StartSessionSchema>;
export type SendMessage = z.infer<typeof SendMessageSchema>;
export type PictureType = z.infer<typeof PictureTypeSchema>;
export type Attachment = z.infer<typeof AttachmentSchema>;
export type Attached = z.infer<typeof AttachedSchema>;
export type PictureAnswer = z.infer<typeof PictureAnswerSchema>;
export type SessionAnswer = z.infer<typeof SessionAnswerSchema>;
export type SessionHistory = z.infer<typeof SessionHistorySchema>;
