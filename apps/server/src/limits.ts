import type { StreamLimits } from './events/eventStreams';
import type { ConnectionLimits } from './http/connections';
import type { HeldLimits } from './http/heldBytes';
import { MAX_PROJECT_SESSIONS, MAX_SESSIONS, MAX_STORED_BYTES } from '@sidepiper/protocol';

/**
 * What one server allows, so that someone with the access key can't fill its memory or disk. The owner can't change
 * these: only the tests set smaller ones, to reach a limit that is too large to reach in a test.
 */
export interface ServerLimits extends StreamLimits, ConnectionLimits, HeldLimits {
  /** Conversations in one project, and on the whole server. */
  readonly projectSessions: number;
  readonly sessions: number;
  /** All conversations together, as saved. */
  readonly storedBytes: number;
  /** Claudes that wait with nothing to do. Those that work aren't counted: MAX_WORKING_SESSIONS limits them. */
  readonly idleClaudes: number;
  /** Pictures on the disk, Claude's copies of them included. */
  readonly pictureBytes: number;
  /** Calls of tools in one request. */
  readonly steps: number;
  /**
   * Free space below which no message is taken, on the drive with SidePiper's data and on the one with the home folder,
   * where Claude Code keeps copies that stay after a conversation is deleted.
   */
  readonly freeDiskBytes: number;
}

export const SERVER_LIMITS: ServerLimits = {
  projectSessions: MAX_PROJECT_SESSIONS,
  sessions: MAX_SESSIONS,
  storedBytes: MAX_STORED_BYTES,
  idleClaudes: 4,
  projectStreams: 5,
  streams: 50,
  waitingBytes: 200 * 1024 * 1024,
  pictureBytes: 1024 * 1024 * 1024,
  steps: 1_000,
  headersMs: 10_000,
  requestMs: 5 * 60_000,
  idleMs: 60_000,
  checkEveryMs: 1_000,
  connections: 200,
  heldBytes: 100 * 1024 * 1024,
  heldForSmallBytes: 10 * 1024 * 1024,
  freeDiskBytes: 500 * 1024 * 1024,
};
