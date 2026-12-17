/**
 * Everything the extension and the panel say to each other. Both sides check what arrives with these schemas.
 *
 * The panel is built for a browser, so this file can't import anything from Node.js or VS Code.
 */
import * as z from 'zod';

/** What happened, and what to do about it. Never a raw error code. */
const ProblemSchema = z.object({
  summary: z.string(),
  nextStep: z.string(),
  /** The field of the Connect form to correct, when that could solve it. */
  field: z.enum(['address', 'key']).nullable(),
});

const ServerSchema = z.object({
  /** Such as "my-server.com". */
  name: z.string(),
  /** Anyone on the same network could read what is sent. */
  warnUnencrypted: z.boolean(),
});

const ConnectionViewSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('notConnected') }),
  z.object({ status: z.literal('connecting'), server: ServerSchema }),
  z.object({ status: z.literal('connected'), server: ServerSchema, isKeySaved: z.boolean() }),
  /** The problem stays null at first, because most interruptions end by themselves. */
  z.object({ status: z.literal('reconnecting'), server: ServerSchema, problem: ProblemSchema.nullable() }),
  /** SidePiper has stopped trying, because somebody has to change something first. */
  z.object({ status: z.literal('stopped'), server: ServerSchema, problem: ProblemSchema }),
]);

/** The form for entering a server. It never contains the access key. */
const ConnectFormSchema = z.object({
  /** The last server used, so that only the key has to be entered again. */
  address: z.string(),
  isConnecting: z.boolean(),
  problem: ProblemSchema.nullable(),
  /** True while there is still a server to go back to. */
  canCancel: z.boolean(),
});

/**
 * All that the panel needs to draw itself. VS Code throws the panel away whenever it is hidden or moved, so anything
 * that must survive that belongs here. A new part of the panel gets its own field.
 */
export const PanelStateSchema = z.object({
  /** The folder open in VS Code, or null if there is none. */
  projectName: z.string().nullable(),
  connection: ConnectionViewSchema,
  /** Null while the user has nothing to enter. */
  connectForm: ConnectFormSchema.nullable(),
});

/** From the extension to the panel. */
export const ExtensionMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('state'), state: PanelStateSchema }),
]);

/** From the panel to the extension. */
export const PanelMessageSchema = z.discriminatedUnion('type', [
  /** Sent each time the panel starts. The answer is the whole state. */
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('connect'), address: z.string(), key: z.string() }),
  /** Back to the server from before the form was opened. */
  z.object({ type: z.literal('cancelConnect') }),
  /** Opens the form while there is already a server. */
  z.object({ type: z.literal('changeServer') }),
  /** Starts again after SidePiper stopped trying. */
  z.object({ type: z.literal('tryAgain') }),
]);

export type Problem = z.infer<typeof ProblemSchema>;
export type ConnectionView = z.infer<typeof ConnectionViewSchema>;
export type ConnectForm = z.infer<typeof ConnectFormSchema>;
export type PanelState = z.infer<typeof PanelStateSchema>;
export type ExtensionMessage = z.infer<typeof ExtensionMessageSchema>;
export type PanelMessage = z.infer<typeof PanelMessageSchema>;
