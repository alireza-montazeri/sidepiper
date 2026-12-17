/** The whole request counts, not the files inside it. Images grow by a third when sent as JSON. */
export const MAX_REQUEST_BYTES = 25 * 1024 * 1024;

/** The event stream is never quiet for longer than this, so a longer silence means the connection is dead. */
export const KEEP_ALIVE_MS = 15_000;

/** Counts every project on the server, because they all use the same Claude account. */
export const MAX_WORKING_SESSIONS = 4;
