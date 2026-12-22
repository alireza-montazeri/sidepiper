import { useId } from 'react';
import type { TaskState, TaskView } from '../../src/panel/messages';
import { lastUse, UNTITLED } from '../chat/ConversationList';
import { FolderNeeded } from '../code/FolderNeeded';
import { usePanel } from '../host';
import { DoneIcon, ErrorIcon, RunningIcon, StoppedIcon } from '../shared/icons';

/** In words, and an icon that only repeats them. */
const STATES: Record<TaskState, { readonly words: string; readonly Icon: () => React.JSX.Element }> = {
  working: { words: 'Working', Icon: RunningIcon },
  completed: { words: 'Completed', Icon: DoneIcon },
  stopped: { words: 'Stopped', Icon: StoppedIcon },
  failed: { words: 'Failed. Open it to see what happened.', Icon: ErrorIcon },
};

/** Every Code conversation of this folder, and how each is doing. */
export function AgentsTab() {
  const { state } = usePanel();
  if (!state) return null;
  // Tasks are Code conversations, which need the folder as much as the Code tab does.
  if (state.folder !== 'ready') return <FolderNeeded why={state.folder} />;
  const { tasks, isListed, working } = state.agents;
  return (
    <div className="agents">
      <p className="tasks-summary" role="status" aria-label="Tasks">
        {summaryOf(working)}
      </p>
      {tasks.length > 0 ? (
        <ul className="tasks" aria-label="Tasks">
          {tasks.map((task) => (
            <Task key={task.id} task={task} />
          ))}
        </ul>
      ) : isListed ? (
        <div className="welcome">
          <h2>No tasks yet</h2>
          <p>A task is a conversation in the Code tab, which Claude works on while you do something else. Start one there, and follow it here.</p>
        </div>
      ) : (
        <p className="loading">Loading the tasks…</p>
      )}
      <p className="tasks-note">Tasks pause while this computer is off or VS Code is closed, and go on when you open this folder again.</p>
    </div>
  );
}

function summaryOf(working: number): string {
  const busy = working === 0 ? 'and no task is working.' : working === 1 ? '1 task is working.' : `${String(working)} tasks are working.`;
  return working === 0 ? `Nothing needs you, ${busy}` : `Nothing needs you. ${busy}`;
}

function Task({ task: { title, state, updated } }: { readonly task: TaskView }) {
  const titleId = useId();
  const stateId = useId();
  const { words, Icon } = STATES[state];
  return (
    <li>
      {/* Focusable, so that the keyboard can reach a card and a screen reader reads it. */}
      <article className={`task ${state}`} aria-labelledby={titleId} aria-describedby={stateId} tabIndex={0}>
        <h2 id={titleId}>{title === '' ? UNTITLED : title}</h2>
        <p id={stateId} className="task-state">
          <Icon />
          {words}
        </p>
        <time dateTime={new Date(updated).toISOString()}>{lastUse(updated)}</time>
      </article>
    </li>
  );
}
