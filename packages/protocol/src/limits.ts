/** The whole request counts, not the files inside it. Images grow by a third when sent as JSON. */
export const MAX_REQUEST_BYTES = 25 * 1024 * 1024;

/** The event stream is never quiet for longer than this, so a longer silence means the connection is dead. */
export const KEEP_ALIVE_MS = 15_000;

/** Counts every project on the server, because they all use the same Claude account. */
export const MAX_WORKING_SESSIONS = 4;

/** Typed text in one message, counted in UTF-8. More uses up the plan quickly, and Claude can't keep much more in mind. */
export const MAX_TEXT_BYTES = 500 * 1024;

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
