import type { Actor } from '@sidepiper/protocol';

/** Said on its own line, so that nobody waits for somebody else to act, or tries what only another can do. */
export const WHO_ACTS: Readonly<Record<Actor, string>> = {
  user: 'You can fix this yourself.',
  owner: 'Only whoever set up the server can fix this.',
  nobody: 'Nobody has to do anything. It passes by itself.',
};
