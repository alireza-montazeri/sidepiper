/** A problem the owner can fix. Its message is printed by itself, so it has to say what to do. */
export class StartupError extends Error {}

/**
 * How the program ends after such a problem, where a crash ends it with 1. Starting it again can't help, so the service
 * file, sidepiper.service, tells systemd not to. 78 is the usual number for wrong settings.
 */
export const OWNER_MUST_FIX = 78;
