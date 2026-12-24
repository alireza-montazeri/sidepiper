/**
 * Everything the extension and the panel say to each other. Both sides check what arrives with these schemas.
 *
 * The panel is built for a browser, so this file can't import anything from Node.js or VS Code.
 */
import {
  ActorSchema,
  AttachmentSchema,
  BillingSchema,
  HistoryItemSchema,
  LastRequestSchema,
  MAX_ATTACHMENTS,
  PictureTypeSchema,
  SessionModeSchema,
  SignInEndsSchema,
  SkillSchema,
} from '@sidepiper/protocol';
import * as z from 'zod';

/** What happened, and what to do about it. Never a raw error code. */
const ProblemSchema = z.object({
  summary: z.string(),
  nextStep: z.string(),
  /** The field of the Connect form to correct, when that could solve it. */
  field: z.enum(['address', 'key']).nullable(),
  actor: ActorSchema,
  kind: z.string().max(40),
});

/** What the server said of Claude Code at the last check. "unknown" also when that check failed. */
const ClaudeViewSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('notInstalled') }),
  z.object({ state: z.literal('signedOut') }),
  z.object({
    state: z.literal('signedIn'),
    billing: BillingSchema,
    signInEnds: SignInEndsSchema.nullable(),
    /** The user put away the notice about this billing on this server. */
    isBillingSeen: z.boolean(),
  }),
  z.object({ state: z.literal('unknown') }),
]);

const ServerSchema = z.object({
  /** Such as "alex@203.0.113.10". */
  name: z.string(),
});

const ConnectionViewSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('notConnected') }),
  z.object({ status: z.literal('connecting'), server: ServerSchema }),
  z.object({ status: z.literal('connected'), server: ServerSchema, isSaved: z.boolean(), claude: ClaudeViewSchema }),
  /** The problem stays null at first, because most interruptions end by themselves. */
  z.object({ status: z.literal('reconnecting'), server: ServerSchema, problem: ProblemSchema.nullable() }),
  /** SidePiper has stopped trying, because somebody has to change something first. */
  z.object({ status: z.literal('stopped'), server: ServerSchema, problem: ProblemSchema }),
]);

/** The form for entering a server. It never contains the access key. */
const ConnectFormSchema = z.object({
  /** The last server used, so that it doesn't have to be entered again. */
  address: z.string(),
  isConnecting: z.boolean(),
  problem: ProblemSchema.nullable(),
  /** True while there is still a server to go back to. */
  canCancel: z.boolean(),
});

/** The conversation that a tab shows. Its finished entries come in messages of their own, because they can be large. */
const OpenConversationSchema = z.object({
  id: z.string(),
  status: z.enum(['idle', 'working']),
  /** While Claude tries to reach Anthropic again: which try this is, of how many at most. */
  retry: z.object({ attempt: z.int(), of: z.int() }).nullable(),
  /** What Claude has written so far of the entry it is working on. */
  partial: z.string(),
  /** False until it has been loaded once. Until then there are no entries to show. */
  isLoaded: z.boolean(),
});

/**
 * What happened to the message the panel sent last, under the name the panel gave it. Only the open conversation can be
 * sending, because another one can't be opened until the server has the message.
 */
const SendViewSchema = z.discriminatedUnion('status', [
  z.object({ id: z.string(), status: z.literal('sending') }),
  /** The extension has emptied the message box. */
  z.object({ id: z.string(), status: z.literal('accepted') }),
  /** The typed text stays, so it can be sent again. */
  z.object({ id: z.string(), status: z.literal('failed'), problem: ProblemSchema }),
]);

/** One conversation in the list of past ones. */
const ListedConversationSchema = z.object({
  id: z.string(),
  /** Empty if there is nothing to take one from. */
  title: z.string(),
  /** Milliseconds since 1970: when it was last used. */
  updated: z.int(),
  status: z.enum(['idle', 'working']),
  lastRequest: LastRequestSchema,
});

/** What the user can choose for the next message, and what it uses now. */
const ChoiceViewSchema = z.object({
  /** Offered by the server, the first being its default. Empty until it has said which. */
  models: z.array(z.string()),
  /** Shown below those. */
  otherModels: z.array(z.string()),
  /** Whether the server takes any model by its full name. */
  takesNames: z.boolean(),
  /** Null while no model is known. */
  model: z.string().nullable(),
  /** Chosen last, but not offered by the server any more, so a new conversation uses the first model instead. */
  unofferedModel: z.string().nullable(),
  /** Offered by the server, the first being its default. Empty with one that knows none. */
  efforts: z.array(z.string()),
  effort: z.string().nullable(),
});

const ChatViewSchema = z.object({
  /** Null until the first message, and after New conversation. */
  conversation: OpenConversationSchema.nullable(),
  /** About the conversation: it couldn't be loaded, deleted or stopped, or it was deleted elsewhere. */
  notice: ProblemSchema.nullable(),
  send: SendViewSchema.nullable(),
  /** From pressing Stop until the reply has ended. */
  isStopping: z.boolean(),
  /**
   * This folder's conversations of this tab in which something was sent, newest first. Null until the server has said
   * which there are.
   */
  conversations: z.array(ListedConversationSchema).nullable(),
  choice: ChoiceViewSchema,
});

/** Only the letters of base64, so that it can go into a data address as it is. */
const Base64Schema = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);

/** A picture of a sent message. The extension has checked that it is the kind of picture it says. */
const PictureViewSchema = z.object({ type: PictureTypeSchema, data: Base64Schema });

/** A file attached to the unsent message. A picture comes with what it holds, so that the panel can show it small. */
const DraftFileSchema = z.discriminatedUnion('kind', [
  /** The extension has checked that it is the kind of picture it says. */
  z.object({ kind: z.literal('picture'), id: z.string(), name: z.string(), type: PictureTypeSchema, size: z.int(), data: Base64Schema }),
  /** The size is that of the text as it is sent, in UTF-8. */
  z.object({ kind: z.literal('text'), id: z.string(), name: z.string(), size: z.int() }),
]);

/**
 * The unsent message of one conversation. The extension keeps it, so that it survives hiding the panel and switching to
 * another conversation. It comes in a message part of its own, because it can be large.
 */
const DraftViewSchema = z.object({
  /** The conversation it belongs to, or "new" for one that hasn't started yet. */
  key: z.string(),
  text: z.string(),
  /**
   * Goes up whenever the extension itself changes the text, as when a message was sent. The panel keeps what is typed
   * until then, because the extension may not have heard of the last key that was pressed yet.
   */
  textRevision: z.int(),
  /** Kept while VS Code runs. They stay until the server has accepted the message, as the text does. */
  files: z.array(DraftFileSchema),
  /** Of files that were attached before VS Code closed. They weren't kept, so they have to be attached again. */
  lostFiles: z.array(z.string()),
  /** Files that the extension left out of the last attach, after the panel had let them through, each saying why. */
  refusals: z.array(ProblemSchema),
});

/** Lines added and removed, or why there are none to count. */
const LineCountsSchema = z.union([z.object({ added: z.int(), removed: z.int() }), z.enum(['endings', 'notText', 'tooLarge'])]);

/** A change to a file that Claude wants, and the user has to decide. SidePiper worked it out, so none of it is in Claude's words. */
const FileApprovalSchema = z.object({
  id: z.string(),
  path: z.string(),
  kind: z.enum(['create', 'change', 'delete']),
  /** Why SidePiper asks: always before deleting, or the file can make something run, or the user chose to be asked. */
  why: z.enum(['delete', 'runs', 'setting']),
  lines: LineCountsSchema,
});

/** A command that Claude wants to run, or an app to start. The command is Claude's, exactly as it would run. */
const CommandApprovalSchema = z.object({
  id: z.string(),
  kind: z.enum(['run', 'start']),
  command: z.string(),
  /** When SidePiper stops a command. Null for an app, which keeps running. */
  seconds: z.int().nullable(),
});

const ApprovalSchema = z.union([FileApprovalSchema, CommandApprovalSchema]);

const ModifiedFileSchema = z.object({
  path: z.string(),
  kind: z.enum(['new', 'changed', 'deleted']),
  lines: LineCountsSchema,
  /** Why it couldn't be undone, and what to do about it. */
  problem: z.string().nullable(),
});

/** What Claude changed in one conversation, for as long as it can be undone. */
const ModifiedSchema = z.object({
  conversationId: z.string(),
  /** The server doesn't have the conversation any more. */
  isGone: z.boolean(),
  files: z.array(ModifiedFileSchema),
  /** What was noted about some earlier changes can't be read, so those can't be undone. */
  isDamaged: z.boolean(),
  /** What came of the last undo. */
  result: z.string().nullable(),
  /** Claude may still change something, so nothing can be undone yet. */
  isBusy: z.boolean(),
  /** A command or an app has run in this conversation, and Undo doesn't cover what it did. */
  commandsRan: z.boolean(),
});

/** Something that start_app started in the open conversation. */
const AppViewSchema = z.object({
  id: z.string(),
  /** Claude's, exactly as it runs. */
  command: z.string(),
  status: z.enum(['starting', 'running', 'stopping', 'stopped', 'ended']),
  /** On this computer, built by SidePiper from the port its program listens on. */
  address: z.string().nullable(),
  /** The end of what it printed, once it has ended by itself. */
  output: z.string().nullable(),
  /** How it ended by itself. */
  code: z.int().nullable(),
});

/** What Claude does to the files of the project. Only in Code. */
const WorkSchema = z.object({
  /** In the open conversation. */
  approval: ApprovalSchema.nullable(),
  modified: ModifiedSchema.nullable(),
  /** In the open conversation, oldest first. */
  apps: z.array(AppViewSchema),
  /** All conversations that wait for an answer of the user. */
  asking: z.array(z.string()),
});

/**
 * How a task is doing. A question that waits wins over every other state. Stopped is the user's own doing, so it is
 * neither Completed nor Failed.
 */
const TaskStateSchema = z.enum(['needsApproval', 'working', 'completed', 'stopped', 'failed']);

/** A Code conversation of this folder in which something was sent, as the Agents tab shows it. */
const TaskViewSchema = z.object({
  id: z.string(),
  /** Empty if there is nothing to take one from, or the server hasn't said yet. */
  title: z.string(),
  state: TaskStateSchema,
  /** Milliseconds since 1970: when it last did something. 0 if the server hasn't said yet. */
  updated: z.int(),
  /** The user stopped it, and the server hasn't said yet that it has. */
  isStopping: z.boolean(),
  /** SidePiper's words for how it failed. Missing if it didn't, or the server is older. */
  problem: z.string().optional(),
});

/** The message box of the Agents tab, which starts a new task each time. */
const TaskBoxSchema = ChatViewSchema.pick({ send: true, choice: true });

/** Everything the Agents tab shows, worked out in one place. */
const AgentsViewSchema = z.object({
  /** Newest first, by when they started. */
  tasks: z.array(TaskViewSchema),
  /** False until the server has said which conversations there are. */
  isListed: z.boolean(),
  /** How many tasks wait for an answer of the user. The number on SidePiper's icon is the same. */
  needsYou: z.int(),
  /** How many tasks Claude is working on. */
  working: z.int(),
  /** What went wrong last in the tab, with what to do about it. */
  problem: ProblemSchema.nullable(),
  box: TaskBoxSchema,
});

/**
 * Who looks at what Claude does. With "manual" every change to a file asks first. With "auto" changes apply at once, apart
 * from the ones that always ask, as every command does. With "autoMode" nothing asks, because Claude Code's own check looks
 * at it instead (D-127). That goes for one conversation, and the other two for all of them.
 */
const AcceptSchema = z.enum(['manual', 'auto', 'autoMode']);

/** The folder open in VS Code, and why Claude can't work on it, if it can't. */
const FolderStatusSchema = z.enum(['ready', 'noFolder', 'notLocal', 'restricted']);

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
  folder: FolderStatusSchema,
  chat: ChatViewSchema,
  code: ChatViewSchema,
  work: WorkSchema,
  agents: AgentsViewSchema,
  accept: z.object({
    /** For the open conversation in Code, and for the next task in Agents. */
    code: AcceptSchema,
    agents: AcceptSchema,
    /** The server knows Auto mode. */
    offersAutoMode: z.boolean(),
  }),
  /** What a message in Code and Agents can start with "/". Empty with a server that offers none. */
  skills: z.array(SkillSchema),
  /** Changes each time the user asks VS Code to show a question that waits. The panel then opens the Code tab, once. */
  reveal: z.string().nullable(),
});

/**
 * The finished entries of a loaded conversation, from this position on. Sent whole when the panel starts and after each
 * load, and then only what changed.
 */
const EntriesSchema = z.object({ conversationId: z.string(), from: z.int().min(0), entries: z.array(HistoryItemSchema) });

/** What changed in one tab and can be large. */
const ChangesSchema = z.object({
  /**
   * Entries that changed come with the state, so the panel never draws a finished reply next to the same text being
   * written.
   */
  entries: EntriesSchema.nullable(),
  /** Comes along when the panel starts, when another conversation opens, and when the extension changed it. */
  draft: DraftViewSchema.nullable(),
});

/** From the extension to the panel. */
export const ExtensionMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('state'),
    state: PanelStateSchema,
    changes: z.object({ chat: ChangesSchema, code: ChangesSchema, agents: ChangesSchema.pick({ draft: true }) }),
  }),
  /** The answer to "loadPicture". Null if it couldn't be loaded, or wasn't what it should be: then its name shows instead. */
  z.object({ type: z.literal('picture'), conversationId: z.string(), id: z.string(), picture: PictureViewSchema.nullable() }),
]);

/** Which tab's conversation it is about. Chat and Code each have their own. */
const ofTab = { mode: SessionModeSchema };

/** Which message box it is about. The Agents tab has one too, which starts a Code conversation. */
const BoxSchema = z.enum(['chat', 'code', 'agents']);
const ofBox = { mode: BoxSchema };

/** From the panel to the extension. */
export const PanelMessageSchema = z.discriminatedUnion('type', [
  /** Sent each time the panel starts. The answer is the whole state. */
  z.object({ type: z.literal('ready') }),
  /** The key only for a server on this computer. */
  z.object({ type: z.literal('connect'), address: z.string(), key: z.string().nullable() }),
  /** Back to the server from before the form was opened. */
  z.object({ type: z.literal('cancelConnect') }),
  /** Opens the form while there is already a server. */
  z.object({ type: z.literal('changeServer') }),
  /** Shows the view on the left, where the server is entered. */
  z.object({ type: z.literal('showConnection') }),
  /** Shows the view with Chat, Code and Agents. */
  z.object({ type: z.literal('openChat') }),
  /** VS Code's own settings, those of SidePiper. */
  z.object({ type: z.literal('openSettings') }),
  /** The extension asks first. */
  z.object({ type: z.literal('disconnect') }),
  /** Starts again after SidePiper stopped trying. */
  z.object({ type: z.literal('tryAgain') }),
  /** Asks the server about Claude on it again. */
  z.object({ type: z.literal('checkClaude') }),
  /** Puts the details for support on the clipboard. */
  z.object({ type: z.literal('copyDetails') }),
  /** OK on the notice about how Claude is billed. */
  z.object({ type: z.literal('putAwayBilling'), billing: BillingSchema }),
  /** What is typed now, in the message box of this conversation. */
  z.object({ type: z.literal('draft'), ...ofBox, key: z.string().max(100), text: z.string() }),
  /** Files the panel has read and checked, for the message box of this conversation. */
  z.object({ type: z.literal('attach'), ...ofBox, key: z.string().max(100), files: z.array(AttachmentSchema).max(MAX_ATTACHMENTS) }),
  z.object({ type: z.literal('detach'), ...ofBox, key: z.string().max(100), id: z.string().max(100) }),
  /** A picture of a sent message, by its ID in the conversation's history. Both are IDs the server gave, so nothing else passes. */
  z.object({ type: z.literal('loadPicture'), ...ofTab, conversationId: z.uuid(), id: z.uuid() }),
  /** Applies from the next message of this conversation. The extension asks first about a model that may cost extra. */
  z.object({ type: z.literal('chooseModel'), ...ofBox, key: z.string().max(100), model: z.string().max(100) }),
  /** The user wants to type the name of a model that isn't in the list. VS Code asks for it. */
  z.object({ type: z.literal('askModelName'), ...ofBox, key: z.string().max(100) }),
  /** Auto mode counts for the conversation with this key, and the others for all, from the next change on. */
  z.object({ type: z.literal('chooseAccept'), mode: BoxSchema.exclude(['chat']), key: z.string().max(100), accept: AcceptSchema }),
  z.object({ type: z.literal('chooseEffort'), ...ofBox, key: z.string().max(100), effort: z.string().max(100) }),
  /** The panel names each message, so that it can tell when the extension has it. */
  z.object({ type: z.literal('send'), ...ofBox, id: z.string().max(100), key: z.string().max(100), text: z.string() }),
  z.object({ type: z.literal('stop'), ...ofTab }),
  z.object({ type: z.literal('newConversation'), ...ofTab }),
  /** One from the list of past conversations. */
  z.object({ type: z.literal('open'), ...ofTab, id: z.string().max(100) }),
  /** The extension asks first. An ID the server gave, so nothing else passes. */
  z.object({ type: z.literal('delete'), ...ofTab, id: z.uuid() }),
  /** A task from the Agents tab, shown in the Code tab. */
  z.object({ type: z.literal('openTask'), id: z.uuid() }),
  z.object({ type: z.literal('stopTask'), id: z.uuid() }),
  /** What the user decided about a question. The extension ignores one that is no longer asked. */
  z.object({
    type: z.literal('answerApproval'),
    id: z.string().max(100),
    isAllowed: z.boolean(),
    /** Allowed for the rest of the conversation. Only a command can be. */
    forConversation: z.boolean().optional(),
  }),
  /** Opens VS Code's before-and-after view of what a question is about. */
  z.object({ type: z.literal('viewApproval'), id: z.string().max(100) }),
  /** Of an app in the open conversation. The extension opens only the address it found itself. */
  z.object({ type: z.literal('openApp'), id: z.string().max(100) }),
  z.object({ type: z.literal('stopApp'), id: z.string().max(100) }),
  /** The card of an app that has ended. */
  z.object({ type: z.literal('removeApp'), id: z.string().max(100) }),
  /** The question whose card is on screen now, if one is. VS Code tells the user about any other. */
  z.object({ type: z.literal('seeing'), approvalId: z.string().max(100).nullable() }),
  /** The same for a file that Claude changed. A conversation's ID names its folder of originals, so nothing else may pass. */
  z.object({ type: z.literal('viewModified'), conversationId: z.uuid(), path: z.string() }),
  /** Forgets the originals. No file changes. */
  z.object({ type: z.literal('keepAll'), conversationId: z.uuid() }),
  /** The extension asks first. */
  z.object({ type: z.literal('undoAll'), conversationId: z.uuid() }),
  /** Shows VS Code's dialog for opening a folder. */
  z.object({ type: z.literal('openFolder') }),
  /** Shows VS Code's page for trusting the folder. Only the user can do that. */
  z.object({ type: z.literal('manageTrust') }),
  /** A link in one of Claude's replies. The extension checks it again before VS Code opens it. */
  z.object({ type: z.literal('openLink'), url: z.string() }),
]);

export type Problem = z.infer<typeof ProblemSchema>;
export type ConnectionView = z.infer<typeof ConnectionViewSchema>;
export type ClaudeView = z.infer<typeof ClaudeViewSchema>;
export type ConnectForm = z.infer<typeof ConnectFormSchema>;
export type OpenConversation = z.infer<typeof OpenConversationSchema>;
export type SendView = z.infer<typeof SendViewSchema>;
export type ListedConversation = z.infer<typeof ListedConversationSchema>;
export type FolderStatus = z.infer<typeof FolderStatusSchema>;
export type ChatView = z.infer<typeof ChatViewSchema>;
export type LineCounts = z.infer<typeof LineCountsSchema>;
export type Approval = z.infer<typeof ApprovalSchema>;
export type FileApproval = z.infer<typeof FileApprovalSchema>;
export type CommandApproval = z.infer<typeof CommandApprovalSchema>;
export type AppView = z.infer<typeof AppViewSchema>;
export type ModifiedFile = z.infer<typeof ModifiedFileSchema>;
export type Modified = z.infer<typeof ModifiedSchema>;
export type Work = z.infer<typeof WorkSchema>;
export type TaskState = z.infer<typeof TaskStateSchema>;
export type TaskView = z.infer<typeof TaskViewSchema>;
export type AgentsView = z.infer<typeof AgentsViewSchema>;
export type Accept = z.infer<typeof AcceptSchema>;
export type ChoiceView = z.infer<typeof ChoiceViewSchema>;
export type TaskBox = z.infer<typeof TaskBoxSchema>;
export type Box = z.infer<typeof BoxSchema>;
export type DraftView = z.infer<typeof DraftViewSchema>;
export type DraftFile = z.infer<typeof DraftFileSchema>;
export type PictureView = z.infer<typeof PictureViewSchema>;
export type PanelState = z.infer<typeof PanelStateSchema>;
export type EntriesChange = z.infer<typeof EntriesSchema>;
export type Changes = z.infer<typeof ChangesSchema>;
export type ExtensionMessage = z.infer<typeof ExtensionMessageSchema>;
export type PanelMessage = z.infer<typeof PanelMessageSchema>;
