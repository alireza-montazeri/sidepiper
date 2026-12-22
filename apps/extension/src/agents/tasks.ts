import type { SessionSummary } from '@sidepiper/protocol';
import type { AgentsView, TaskState } from '../panel/messages';

/**
 * Works out the state of every task: each Code conversation of this folder in which something was sent. The Agents tab
 * shows what this says. Doesn't use VS Code, so it can be tested alone.
 *
 * @param sessions The Code conversations the server listed. Null until it has said which there are.
 */
export function tasksOf(sessions: readonly SessionSummary[] | null): AgentsView {
  const tasks = [...(sessions ?? [])]
    // By when they started, so that a card never moves while the mouse or the keyboard is on it.
    .sort((one, other) => other.created - one.created || (one.id < other.id ? -1 : 1))
    .flatMap(({ id, title, updated, ...session }) => {
      const state = stateOf(session);
      return state === null ? [] : [{ id, title, state, updated }];
    });
  return { tasks, isListed: sessions !== null, working: tasks.filter(({ state }) => state === 'working').length };
}

/** Null for a conversation in which nothing was sent. It has nothing to show. */
function stateOf({ status, lastRequest }: Pick<SessionSummary, 'status' | 'lastRequest'>): TaskState | null {
  if (status === 'working') return 'working';
  return lastRequest === 'none' ? null : lastRequest;
}
