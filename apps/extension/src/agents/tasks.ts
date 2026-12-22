import type { SessionSummary } from '@sidepiper/protocol';
import type { AgentsView, TaskState, TaskView } from '../panel/messages';

export interface TasksInput {
  /** The Code conversations the server listed. Null until it has said which there are. */
  readonly sessions: readonly SessionSummary[] | null;
  /** The conversations with a question that waits for the user. */
  readonly asking: readonly string[];
  /** The conversations the user has stopped, until the server says they are. */
  readonly stopping: ReadonlySet<string>;
}

/**
 * Works out the state of every task: each Code conversation of this folder in which something was sent, and each one
 * that waits for an answer of the user. The Agents tab, its count and the number on SidePiper's icon all show what this
 * says, so they can't disagree. Doesn't use VS Code, so it can be tested alone.
 */
export function tasksOf({ sessions, asking, stopping }: TasksInput): Omit<AgentsView, 'problem' | 'box'> {
  const listed = new Map((sessions ?? []).map((session) => [session.id, session]));
  const waits = new Set(asking);
  // A question can come before the server's news of its conversation, and it must never be missed.
  const unlisted = asking
    .filter((id) => !listed.has(id))
    .map((id): TaskView => ({ id, title: '', state: 'needsApproval', updated: 0, isStopping: stopping.has(id) }));
  const known = [...listed.values()]
    // By when they started, so that a card never moves while the mouse or the keyboard is on it.
    .sort((one, other) => other.created - one.created || (one.id < other.id ? -1 : 1))
    .flatMap(({ id, title, updated, problem, ...session }) => {
      const state = waits.has(id) ? 'needsApproval' : stateOf(session);
      const failure = state === 'failed' && problem !== undefined ? { problem } : {};
      return state === null ? [] : [{ id, title, state, updated, isStopping: stopping.has(id), ...failure }];
    });
  const tasks = [...unlisted, ...known];
  const count = (state: TaskState) => tasks.filter((task) => task.state === state).length;
  return { tasks, isListed: sessions !== null, needsYou: count('needsApproval'), working: count('working') };
}

/** Null for a conversation in which nothing was sent. It has nothing to show. */
function stateOf({ status, lastRequest }: Pick<SessionSummary, 'status' | 'lastRequest'>): TaskState | null {
  if (status === 'working') return 'working';
  return lastRequest === 'none' ? null : lastRequest;
}
