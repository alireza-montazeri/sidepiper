import type { ErrorItem } from '@sidepiper/protocol';
import { useId, useState } from 'react';
import { splitFirstSentence } from '../../src/text/sentences';
import { visible } from '../../src/text/visible';
import { CopyDetails } from '../shared/CopyDetails';
import { ErrorIcon } from '../shared/icons';
import { WHO_ACTS } from '../shared/whoActs';
import { resetWords } from './resetWords';

/**
 * A request that failed: what happened, who acts, and what to do next. Claude Code's own words can tell the user to do
 * what they can't, such as "run /login", so they only show when asked for.
 */
export function ProblemEntry({ item }: { readonly item: ErrorItem }) {
  const [isOpen, setOpen] = useState(false);
  const saidId = useId();
  const { actor, said, resetsAt } = item;
  // SidePiper's words, but they come from the server like everything else in the history.
  const text = visible(item.text);
  // Saved before SidePiper said who acts, so the words are all there is, and they say everything.
  if (actor === undefined) {
    return (
      <article className="entry error" aria-label="Problem">
        <ErrorIcon />
        <div className="problem">
          <p>{text}</p>
          <CopyDetails />
        </div>
      </article>
    );
  }
  const { first, rest } = splitFirstSentence(text);
  return (
    <article className="entry error" aria-label="Problem">
      <ErrorIcon />
      <div className="problem">
        <p className="summary">{first}</p>
        {resetsAt !== undefined && <p>{resetWords(resetsAt)}</p>}
        <p>{WHO_ACTS[actor]}</p>
        {rest !== '' && <p>{rest}</p>}
        {said !== undefined && said !== '' && (
          <>
            <button
              type="button"
              className="secondary details-button"
              aria-expanded={isOpen}
              aria-controls={saidId}
              onClick={() => {
                setOpen(!isOpen);
              }}
            >
              Details
            </button>
            <div id={saidId} hidden={!isOpen}>
              {/* Claude Code's own words, which can hold characters that show as nothing or turn the text around. */}
              {isOpen && <p className="said">{visible(said)}</p>}
            </div>
          </>
        )}
        <CopyDetails />
      </div>
    </article>
  );
}
