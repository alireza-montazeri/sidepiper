import * as z from 'zod';
import { ProjectIdSchema } from './project';

/** Only chatting so far. Working on a project needs tools that don't exist yet, so a request for it is refused. */
export const SessionModeSchema = z.enum(['chat']);

/** How the last request ended. "none" means that no request has ended yet. */
export const LastRequestSchema = z.enum(['none', 'completed', 'stopped', 'failed']);

/** One conversation in a list. */
export const SessionSummarySchema = z.object({
  id: z.uuid(),
  /** Taken from the first message, and empty until then. */
  title: z.string(),
  mode: SessionModeSchema,
  model: z.string(),
  status: z.enum(['idle', 'working']),
  lastRequest: LastRequestSchema,
  /** Milliseconds since 1970, like the next one. */
  created: z.int(),
  /** When the last request started or ended. */
  updated: z.int(),
});

/** One entry in a conversation, in the order the user saw them. */
export const HistoryItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), text: z.string() }),
  // A reply that uses web search consists of several of these.
  z.object({ kind: z.literal('assistant'), text: z.string() }),
  // Something SidePiper has to say, such as "Stopped.".
  z.object({ kind: z.literal('note'), text: z.string() }),
  z.object({ kind: z.literal('error'), text: z.string() }),
]);

/** Strict, so that something this server can't do is refused instead of quietly left out. The same goes for a message. */
export const StartSessionSchema = z.strictObject({
  project: ProjectIdSchema,
  mode: SessionModeSchema,
  /** The server's default if it is missing. */
  model: z.string().optional(),
});

/** The kinds of picture Claude can look at. */
export const PictureTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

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
    /** Counts from this message on. The conversation keeps its model if this is missing. */
    model: z.string().optional(),
  })
  .refine(({ text, attachments = [] }) => text.trim() !== '' || attachments.length > 0, { error: 'The message is empty. Write something, then send it.' });

/** The answer to starting a conversation, to a message, and to a stop. */
export const SessionAnswerSchema = z.object({ session: SessionSummarySchema });

/** Everything needed to show a conversation. Events up to and including "rev" are already in it. */
export const SessionHistorySchema = z.object({
  session: SessionSummarySchema,
  history: z.array(HistoryItemSchema),
  /** What Claude has written of the entry that isn't finished yet. */
  partial: z.string(),
  rev: z.int(),
});

export type SessionMode = z.infer<typeof SessionModeSchema>;
export type LastRequest = z.infer<typeof LastRequestSchema>;
export type SessionSummary = z.infer<typeof SessionSummarySchema>;
export type HistoryItem = z.infer<typeof HistoryItemSchema>;
export type StartSession = z.infer<typeof StartSessionSchema>;
export type SendMessage = z.infer<typeof SendMessageSchema>;
export type PictureType = z.infer<typeof PictureTypeSchema>;
export type Attachment = z.infer<typeof AttachmentSchema>;
export type SessionAnswer = z.infer<typeof SessionAnswerSchema>;
export type SessionHistory = z.infer<typeof SessionHistorySchema>;
