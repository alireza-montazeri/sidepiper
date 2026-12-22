import { MAX_CLAUDE_MESSAGE_BYTES } from './tools';

/** The whole request counts, not the files inside it. Images grow by a third when sent as JSON. */
export const MAX_REQUEST_BYTES = 25 * 1024 * 1024;

/** The event stream is never quiet for longer than this, so a longer silence means the connection is dead. */
export const KEEP_ALIVE_MS = 15_000;

/** Counts every project on the server, because they all use the same Claude account. */
export const MAX_WORKING_SESSIONS = 4;

/**
 * Typed text and attached text files in one message together, counted in UTF-8. More uses up the plan quickly, and too
 * much breaks a conversation for good: Claude refuses every later message in it.
 */
export const MAX_TEXT_BYTES = 500 * 1024;

/**
 * What one message carries as sent: its text, and its pictures in base64, a third larger than their files. The rest of
 * the request is left for what JSON adds, which is at most six bytes for each byte of text.
 */
export const MAX_SENT_BYTES = 22 * 1024 * 1024;

/** Files attached to one message. */
export const MAX_ATTACHMENTS = 10;

/** The name of an attached file, in UTF-16 code units as JavaScript counts them. The extension shortens a longer one before sending it. */
export const MAX_ATTACHMENT_NAME = 100;

/**
 * One conversation as saved. The server keeps it in memory and writes all of it again with every entry, so this keeps
 * that quick. A reply that goes past it may finish, but then the conversation takes no more messages.
 */
export const MAX_SESSION_BYTES = 10 * 1024 * 1024;

/** All conversations as saved, which is also about what the server holds in memory for them. */
export const MAX_STORED_BYTES = 250 * 1024 * 1024;

/** Conversations in one project, and on the whole server. Each is loaded when the server starts. */
export const MAX_PROJECT_SESSIONS = 200;
export const MAX_SESSIONS = 1_000;

/**
 * One event on the stream, in characters. The largest an honest server sends is a call to write a file, whose arguments
 * came in one message from Claude: JSON written again is never longer than it came, and a character takes at least a
 * byte. The rest is room for what the event adds. Everything else is far smaller: a hello that lists every conversation
 * the server keeps is under 1 MB.
 */
export const MAX_EVENT_LENGTH = MAX_CLAUDE_MESSAGE_BYTES + 1024 * 1024;

/**
 * Calls that one hello names as waiting. Far more than an honest server has: at most 4 conversations work at once, and
 * the extension itself carries out 4 calls and keeps 100 waiting in a window.
 */
export const MAX_WAITING_CALLS = 1_000;
