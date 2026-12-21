import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Approval } from '../../src/panel/messages';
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
};

const REASONS: Record<Approval['why'], string> = {
  delete: 'SidePiper always asks before it deletes a file. You can undo it afterwards.',
  runs: 'This file can make your editor, Git or another program run something by itself. Look at the change before you allow it.',
  setting: 'You chose to be asked before every change, in the settings of VS Code.',
};

/** For a screen reader, when the question appears. The path as the card shows it, so that it can't sound like another. */
export function announcementOf({ kind, path }: Approval): string {
  return `${WANTS[kind]}: ${visible(path)}. Choose Allow or Don't allow, above the message box.`;
}

interface ApprovalCardProps {
  readonly approval: Approval;
  /** The card goes while the keyboard is on it. */
  readonly onGone: () => void;
}

/**
 * One thing that Claude may only do if the user says yes. It never takes the keyboard to itself, so that nobody who is
 * typing says yes by accident. Give each question a card of its own.
 */
export function ApprovalCard({ approval: { id, path, kind, why, lines }, onGone }: ApprovalCardProps) {
  const titleId = useId();
  const card = useRef<HTMLElement>(null);
  const canAnswer = useIsOldEnough();
  const [isAnswered, setAnswered] = useState(false);

  // Before the card leaves the page, because afterwards nobody can tell where the keyboard was.
  useLayoutEffect(() => {
    const shown = card.current;
    return () => {
      if (shown?.contains(document.activeElement) === true) onGone();
    };
    // Only when the card goes. The function may be another one each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const answer = (isAllowed: boolean) => (event: React.MouseEvent) => {
    // The second click of a double click may land on a card that has just taken the place of another.
    if (isAnswered || !canAnswer() || event.detail > 1) return;
    setAnswered(true);
    tell({ type: 'answerApproval', id, isAllowed });
  };

  return (
    <section className="approval" aria-labelledby={titleId} ref={card}>
      <h2 id={titleId}>{WANTS[kind]}</h2>
      <p>
        <FilePath path={path} />
      </p>
      <p className="details">{capitalized(describeLines(lines, kind !== 'change'))}.</p>
      <p className="reason">
        {why === 'runs' && <WarningIcon />}
        <span>{REASONS[why]}</span>
      </p>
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
        <button type="button" className="secondary" aria-disabled={isAnswered} onClick={answer(false)}>
          Don't allow
        </button>
        <button type="button" aria-disabled={isAnswered} onClick={answer(true)}>
          Allow
        </button>
      </div>
    </section>
  );
}

/** Asked when something is clicked, so that nothing has to be drawn again for it. */
function useIsOldEnough(): () => boolean {
  const shownAt = useRef(Infinity);
  useEffect(() => {
    shownAt.current = performance.now();
  }, []);
  return () => performance.now() - shownAt.current >= TOO_SOON_MS;
}

function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
