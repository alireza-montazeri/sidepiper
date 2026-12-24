import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { AgentsView, DraftView, TaskState, TaskView } from '../../src/panel/messages';
import { Composer } from '../chat/Composer';
import { lastUse, UNTITLED } from '../chat/ConversationList';
import { FolderNeeded } from '../code/FolderNeeded';
import { tell, usePanel } from '../host';
import { DoneIcon, ErrorIcon, RunningIcon, StoppedIcon, WarningIcon } from '../shared/icons';
import { ProblemText } from '../shared/ProblemText';
import { waitingTasks } from '../shared/waitingTasks';
import { splitFirstSentence } from '../../src/text/sentences';
import { visible } from '../../src/text/visible';

/** In words, and an icon that only repeats them. */
const STATES: Record<TaskState, { readonly words: string; readonly Icon: () => React.JSX.Element }> = {
  needsApproval: { words: 'Needs approval', Icon: WarningIcon },
  working: { words: 'Working', Icon: RunningIcon },
  completed: { words: 'Completed', Icon: DoneIcon },
  stopped: { words: 'Stopped', Icon: StoppedIcon },
  failed: { words: 'Failed. Open it to see what happened.', Icon: ErrorIcon },
};

/** What a screen reader says of a task that comes to be in this state. The others are the user's own doing, or no news. */
const SAID: Partial<Record<TaskState, string>> = { needsApproval: 'needs approval.', completed: 'is completed.', failed: 'failed.' };

/** Only the newest are kept, so that a reconnect that changes many tasks at once says only a little. */
const NEWS_KEPT = 3;

interface News {
  readonly id: number;
  readonly text: string;
}

let lastNews = 0;

/** Until the extension has said otherwise. It always does with its first message. */
const NO_DRAFT: DraftView = { key: 'new', text: '', textRevision: 0, files: [], lostFiles: [], refusals: [] };

/** Where the keyboard goes once the Code tab shows the task. */
export type OpenAt = 'messageBox' | 'question';

interface AgentsTabProps {
  /** Shows the Code tab, which the extension has been asked to show the task in. */
  readonly onOpen?: ((id: string, at: OpenAt) => void) | undefined;
}

/** Every Code conversation of this folder, and how each is doing. */
export function AgentsTab({ onOpen }: AgentsTabProps) {
  const { state, agents: box } = usePanel();
  const frame = useRef<HTMLDivElement>(null);
  if (!state) return null;
  // Tasks are Code conversations, which need the folder as much as the Code tab does.
  if (state.folder !== 'ready') return <FolderNeeded why={state.folder} />;
  const { connection, agents, accept, skills } = state;
  const isOutOfDate = connection.status === 'reconnecting' || connection.status === 'stopped';
  const draft = box.draft ?? NO_DRAFT;
  return (
    <div className="agents-tab" ref={frame}>
      <Tasks agents={agents} isOutOfDate={isOutOfDate} onOpen={onOpen} />
      <div className="composer-frame">
        <Composer
          // A state can come before the answer to "ready", which has the kept text. The box takes that text once.
          key={box.draft === null ? 'waiting' : draft.key}
          mode="agents"
          chat={{ ...agents.box, conversation: null, isStopping: false }}
          accept={{ chosen: accept.agents, offersAutoMode: accept.offersAutoMode }}
          skills={skills}
          draft={draft}
          isConnected={connection.status === 'connected'}
          onSend={() => {
            // The user stays here to start the next task, also after pressing Send rather than Enter.
            frame.current?.querySelector<HTMLElement>('.composer textarea')?.focus();
          }}
        />
      </div>
    </div>
  );
}

interface TasksProps extends AgentsTabProps {
  readonly agents: AgentsView;
  readonly isOutOfDate: boolean;
}

function Tasks({ agents, isOutOfDate, onOpen }: TasksProps) {
  const { tasks, isListed, needsYou, working, problem } = agents;
  const summaryId = useId();
  const news = useNews(agents);
  return (
    <div className="agents">
      {/* Not read out by itself: each change would repeat it. The news below says what changed. */}
      <p id={summaryId} className="tasks-summary">
        {summaryOf(needsYou, working)}
      </p>
      {/* Always there, because a screen reader only announces what changes inside it. */}
      <div className="tasks-problem" role="alert" aria-label="Problem">
        {problem && (
          <>
            <ErrorIcon />
            <ProblemText problem={problem} />
          </>
        )}
      </div>
      {/* The status above the tabs says what to do about the connection. */}
      {isOutOfDate && <p className="tasks-note">SidePiper can't reach the server now, so this may be out of date.</p>}
      {tasks.length > 0 ? (
        <ul className="tasks" aria-label="Tasks" aria-describedby={summaryId}>
          {tasks.map((task) => (
            <Task key={task.id} task={task} onOpen={onOpen} />
          ))}
        </ul>
      ) : isListed ? (
        <div className="welcome">
          <h2>No tasks yet</h2>
          <p>A task is a conversation in the Code tab that Claude works on while you do something else. Write what you want done in the box below to start one, and follow it here.</p>
        </div>
      ) : (
        <p className="loading">Loading the tasks…</p>
      )}
      <p className="tasks-note">Tasks pause while this computer is off or VS Code is closed, and go on when you open this folder again.</p>
      <div className="visually-hidden" role="log" aria-label="Task news">
        {news.map(({ id, text }) => (
          <p key={id}>{text}</p>
        ))}
      </div>
    </div>
  );
}

/** Each task that has come to need the user, to be completed or to fail since the tab opened, once. */
function useNews({ tasks, isListed }: AgentsView): readonly News[] {
  const [heard, setHeard] = useState<{ readonly tasks: readonly TaskView[]; readonly isListed: boolean; readonly news: readonly News[] }>({
    tasks,
    isListed,
    news: [],
  });
  if (heard.tasks !== tasks) {
    // What is there when the tab opens, or when the server first lists its conversations, is old.
    const added = heard.isListed && isListed ? newsOf(heard.tasks, tasks) : [];
    setHeard({ tasks, isListed, news: added.length === 0 ? heard.news : [...heard.news, ...added].slice(-NEWS_KEPT) });
  }
  return heard.news;
}

function newsOf(before: readonly TaskView[], now: readonly TaskView[]): News[] {
  const was = new Map(before.map(({ id, state }) => [id, state]));
  return now.flatMap(({ id, title, state }) => {
    const said = SAID[state];
    if (said === undefined || was.get(id) === state) return [];
    lastNews += 1;
    return [{ id: lastNews, text: `"${nameOf(title)}" ${said}` }];
  });
}

/** The server's words, so a character that shows as nothing, or turns the text around, shows and is read as a code. */
function nameOf(title: string): string {
  return title === '' ? UNTITLED : visible(title);
}

function summaryOf(needsYou: number, working: number): string {
  if (needsYou > 0) {
    const waits = waitingTasks(needsYou);
    if (working === 0) return waits;
    return `${waits} ${String(working)} ${working === 1 ? 'is' : 'are'} working.`;
  }
  const busy = working === 0 ? 'and no task is working.' : working === 1 ? '1 task is working.' : `${String(working)} tasks are working.`;
  return working === 0 ? `Nothing needs you, ${busy}` : `Nothing needs you. ${busy}`;
}

function Task({ task: { id, title, state, updated, isStopping, problem }, onOpen }: AgentsTabProps & { readonly task: TaskView }) {
  const titleId = useId();
  const stateId = useId();
  const { Icon } = STATES[state];
  // The rest of the problem says what to do, which needs the whole of it, in the conversation.
  const words = problem === undefined ? STATES[state].words : `Failed: ${splitFirstSentence(visible(problem)).first}`;
  const name = nameOf(title);
  // The question is answered in its conversation only, where the whole of it shows (D-89).
  const at: OpenAt = state === 'needsApproval' ? 'question' : 'messageBox';
  const canStop = state === 'working' || state === 'needsApproval';
  const open = useRef<HTMLButtonElement>(null);
  const isStopFocused = useRef(false);
  // Stop goes once the task has stopped. Before the browser paints, the keyboard moves to what is left of the card.
  useLayoutEffect(() => {
    if (canStop) return;
    const button = open.current;
    if (isStopFocused.current && button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus();
    isStopFocused.current = false;
  }, [canStop]);
  return (
    <li>
      {/* Focusable, so that the keyboard can reach a card and a screen reader reads it. */}
      <article className={`task ${state}`} aria-labelledby={titleId} aria-describedby={stateId} tabIndex={0}>
        <h2 id={titleId}>{name}</h2>
        <p id={stateId} className="task-state">
          <Icon />
          {words}
        </p>
        {updated > 0 && <time dateTime={new Date(updated).toISOString()}>{lastUse(updated)}</time>}
        <div className="task-actions">
          <button
            ref={open}
            type="button"
            className={at === 'question' ? undefined : 'secondary'}
            aria-label={`${at === 'question' ? 'Review' : 'Open'} "${name}"`}
            onClick={() => {
              tell({ type: 'openTask', id });
              onOpen?.(id, at);
            }}
          >
            {at === 'question' ? 'Review' : 'Open'}
          </button>
          {canStop && (
            <button
              type="button"
              className="secondary"
              aria-label={`Stop "${name}"`}
              onFocus={() => {
                isStopFocused.current = true;
              }}
              onBlur={(event) => {
                // A button that is taken away may still say that it lost the focus, to nothing.
                if (event.relatedTarget !== null || event.currentTarget.isConnected) isStopFocused.current = false;
              }}
              aria-disabled={isStopping}
              onClick={() => {
                if (!isStopping) tell({ type: 'stopTask', id });
              }}
            >
              {isStopping ? 'Stopping…' : 'Stop'}
            </button>
          )}
        </div>
      </article>
    </li>
  );
}
