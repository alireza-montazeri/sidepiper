import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Approval, CommandApproval, FileApproval } from '../../src/panel/messages';
import { visible } from '../../src/text/visible';
import { tell } from '../host';
import { WarningIcon } from '../shared/icons';
import { describeLines } from './describeLines';
import { FilePath } from './FilePath';

/** A click this soon after the card appeared was meant for whatever was there before. */
const TOO_SOON_MS = 500;

const WANTS: Record<Approval['kind'], string> = {
  create: 'Claude wants to create a file',
  change: 'Claude wants to change a file',
  delete: 'Claude wants to delete a file',
  run: 'Claude wants to run a command',
  start: 'Claude wants to start an app',
};

const REASONS: Record<FileApproval['why'], string> = {
  delete: 'SidePiper always asks before it deletes a file. You can undo it afterwards.',
  runs: 'This file can make your editor, Git or another program run something by itself. Look at the change before you allow it.',
  setting: 'You chose to be asked before every change, in the settings of VS Code.',
};

/** For a screen reader, when the question appears. The path or command as the card shows it, so that it can't sound like another. */
export function announcementOf(approval: Approval): string {
  if (isCommand(approval)) {
    return `${WANTS[approval.kind]}: ${visible(approval.command)}. Choose Allow once, Allow for this conversation or Don't allow, above the message box.`;
  }
  return `${WANTS[approval.kind]}: ${visible(approval.path)}. Choose Allow or Don't allow, above the message box.`;
}

interface ApprovalCardProps {
  readonly approval: Approval;
  /** The card goes while the keyboard is on it. */
  readonly onGone: () => void;
  /**
   * Otherwise the answer could reach a Claude that no longer waits for it. Once the connection is back, the server says
   * whether it still does, and the card then either works again or goes (D-96).
   */
  readonly isConnected: boolean;
}

/** Why the card can't be answered while SidePiper isn't connected. */
const NOT_CONNECTED = 'You can answer once SidePiper is connected again.';

/**
 * One thing that Claude may only do if the user says yes. It never takes the keyboard to itself, so that nobody who is
 * typing says yes by accident. Give each question a card of its own.
 */
export function ApprovalCard({ approval, onGone, isConnected }: ApprovalCardProps) {
  const titleId = useId();
  const card = useRef<HTMLElement>(null);
  const answer = useAnswer(approval.id, isConnected);

  // Before the card leaves the page, because afterwards nobody can tell where the keyboard was.
  useLayoutEffect(() => {
    const shown = card.current;
    return () => {
      if (shown?.contains(document.activeElement) === true) onGone();
    };
    // Only when the card goes. The function may be another one each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    // Focusable only by the panel itself, so that Review can lead to the question without leading to a button on it.
    <section className="approval" aria-labelledby={titleId} ref={card} tabIndex={-1}>
      <h2 id={titleId}>{WANTS[approval.kind]}</h2>
      {isCommand(approval) ? <CommandQuestion approval={approval} answer={answer} /> : <FileQuestion approval={approval} answer={answer} />}
    </section>
  );
}

interface QuestionProps<T> {
  readonly approval: T;
  readonly answer: ReturnType<typeof useAnswer>;
}

function FileQuestion({ approval: { id, path, kind, why, lines }, answer }: QuestionProps<FileApproval>) {
  return (
    <>
      <p>
        <FilePath path={path} />
      </p>
      <p className="details">{capitalized(describeLines(lines, kind !== 'change'))}.</p>
      <p className="reason">
        {why === 'runs' && <WarningIcon />}
        <span>{REASONS[why]}</span>
      </p>
      {answer.whyNot}
      <div className="approval-actions">
        <button
          type="button"
          className="secondary"
          onClick={() => {
            tell({ type: 'viewApproval', id });
          }}
        >
          View change
        </button>
        <button type="button" className="secondary" {...answer.state} onClick={answer.with(false)}>
          Don't allow
        </button>
        <button type="button" {...answer.state} onClick={answer.with(true)}>
          Allow
        </button>
      </div>
    </>
  );
}

/**
 * Everything on it but the command is SidePiper's own words. The command comes in full before the choices, so that
 * nobody reaches Allow without it having been in front of them.
 */
function CommandQuestion({ approval: { kind, command, seconds }, answer }: QuestionProps<CommandApproval>) {
  return (
    <>
      <p className="details">
        {kind === 'start' || seconds === null
          ? "It keeps running after Claude's answer, until you or Claude stop it, or VS Code closes."
          : `It runs in your project folder until it finishes, for at most ${duration(seconds)}.`}
      </p>
      <pre className="command">
        <code>
          <CommandText command={command} />
        </code>
      </pre>
      <p className="reason">
        <WarningIcon />
        <span>It can change anything in your project and on your computer, also by running files that Claude just wrote, and Undo doesn't cover it.</span>
      </p>
      <p className="details">Allow for this conversation lets Claude do exactly this again without asking, until VS Code closes.</p>
      {answer.whyNot}
      <div className="approval-actions">
        <button type="button" {...answer.state} onClick={answer.with(true)}>
          Allow once
        </button>
        <button type="button" className="secondary" {...answer.state} onClick={answer.with(true, true)}>
          Allow for this conversation
        </button>
        <button type="button" className="secondary" {...answer.state} onClick={answer.with(false)}>
          Don't allow
        </button>
      </div>
    </>
  );
}

/**
 * Left to right, in the order it runs, whatever languages it holds. Spaces that wouldn't show, several in a row or at
 * either end, are marked, because a command with one more space is another command.
 */
function CommandText({ command }: { readonly command: string }) {
  // Runs of spaces come at odd places, with what lies between them, maybe nothing, at even ones.
  const parts = visible(command).split(/( +)/);
  return (
    <bdo dir="ltr">
      {parts.map((part, index) => {
        const isEnd = (index === 1 && parts[0] === '') || (index === parts.length - 2 && parts.at(-1) === '');
        if (!part.startsWith(' ') || (part.length === 1 && !isEnd)) return part;
        return (
          <Fragment key={index}>
            <span className="spaces" aria-hidden="true">
              {'␣'.repeat(part.length)}
            </span>
            <span className="visually-hidden">{part.length === 1 ? '1 space' : `${String(part.length)} spaces`}</span>
          </Fragment>
        );
      })}
    </bdo>
  );
}

/** An answer goes out once, only while connected, and only if it can't have been meant for something else. */
function useAnswer(id: string, isConnected: boolean) {
  const canAnswer = useIsOldEnough();
  const whyId = useId();
  const [isAnswered, setAnswered] = useState(false);
  return {
    /** For each button that answers. Off buttons stay where the keyboard can reach them, so that their reason can be heard. */
    state: { 'aria-disabled': isAnswered || !isConnected, 'aria-describedby': isConnected ? undefined : whyId },
    whyNot: isConnected ? null : (
      <p className="details" id={whyId}>
        {NOT_CONNECTED}
      </p>
    ),
    with: (isAllowed: boolean, forConversation = false) => (event: React.MouseEvent) => {
      // The second click of a double click may land on a card that has just taken the place of another.
      if (isAnswered || !isConnected || !canAnswer() || event.detail > 1) return;
      setAnswered(true);
      tell({ type: 'answerApproval', id, isAllowed, ...(forConversation && { forConversation }) });
    },
  };
}

/** Asked when something is clicked, so that nothing has to be drawn again for it. */
function useIsOldEnough(): () => boolean {
  const shownAt = useRef(Infinity);
  useEffect(() => {
    shownAt.current = performance.now();
  }, []);
  return () => performance.now() - shownAt.current >= TOO_SOON_MS;
}

function isCommand(approval: Approval): approval is CommandApproval {
  return approval.kind === 'run' || approval.kind === 'start';
}

function duration(seconds: number): string {
  if (seconds % 60 !== 0) return `${String(seconds)} seconds`;
  const minutes = seconds / 60;
  return minutes === 1 ? '1 minute' : `${String(minutes)} minutes`;
}

function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
