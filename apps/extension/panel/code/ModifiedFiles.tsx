import type { SessionMode } from '@sidepiper/protocol';
import { memo, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Modified, ModifiedFile } from '../../src/panel/messages';
import { loadDraft, saveDraft, tell } from '../host';
import { Warning } from '../shared/Warning';
import { describeLines } from './describeLines';
import { FilePath } from './FilePath';

const KINDS: Record<ModifiedFile['kind'], string> = { new: 'New', changed: 'Changed', deleted: 'Deleted' };
const FOLDED = 'code.filesFolded' satisfies `${SessionMode}.${string}`;

interface ModifiedFilesProps {
  readonly modified: Modified;
  /** It goes, or its buttons do, while the keyboard is on them. */
  readonly onGone: () => void;
}

/** What Claude changed in one conversation, for as long as it can be undone. */
export function ModifiedFiles({ modified: { conversationId, isGone, files, isDamaged, result, isBusy, commandsRan }, onGone }: ModifiedFilesProps) {
  const [isFolded, setFolded] = useState(() => loadDraft(FOLDED) === true);
  const listId = useId();
  const noteId = useId();
  const canDecide = files.length > 0 || isDamaged;

  return (
    <section className="modified" aria-label={isGone ? 'Files Claude changed in a conversation that is no longer on this server' : 'Files Claude changed'}>
      {canDecide && (
        <h2>
          <button
            type="button"
            className="fold"
            aria-expanded={!isFolded}
            aria-controls={listId}
            onClick={() => {
              setFolded(!isFolded);
              saveDraft(FOLDED, !isFolded);
            }}
          >
            Files Claude changed{isGone && ' in a conversation that is no longer on this server'} ({files.length})
          </button>
        </h2>
      )}
      <div id={listId} className="modified-list" hidden={isFolded}>
        {isDamaged && (
          <Warning>
            <p>
              What SidePiper noted about some earlier changes is damaged, so those can't be undone. The files are as Claude left them. If you need an
              older version, take it from Git or a backup. Keep all puts this message away.
            </p>
          </Warning>
        )}
        {commandsRan && <p className="modified-note">Commands ran in this conversation. Undo doesn't cover what they did.</p>}
        {files.length > 0 && (
          <ul>
            {files.map((file) => (
              <File key={file.path} conversationId={conversationId} {...file} />
            ))}
          </ul>
        )}
      </div>
      {/* Always there, because a screen reader only announces what changes inside it. */}
      <p role="status" aria-label="Undo" className="modified-note">
        {result}
      </p>
      {canDecide && (
        <Actions onGone={onGone}>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              tell({ type: 'keepAll', conversationId });
            }}
          >
            Keep all
          </button>
          {files.length > 0 && (
            <button
              type="button"
              className="secondary"
              aria-disabled={isBusy}
              aria-describedby={isBusy ? noteId : undefined}
              onClick={() => {
                if (!isBusy) tell({ type: 'undoAll', conversationId });
              }}
            >
              Undo all
            </button>
          )}
        </Actions>
      )}
      {isBusy && files.length > 0 && (
        <p id={noteId} className="modified-note">
          To undo, stop Claude first, or wait until it has finished.
        </p>
      )}
    </section>
  );
}

/** Tells when it goes with the keyboard on one of its buttons, as after "Keep all". */
function Actions({ onGone, children }: { readonly onGone: () => void; readonly children: React.ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const shown = frame.current;
    return () => {
      if (shown?.contains(document.activeElement) === true) onGone();
    };
    // Only when the buttons go. The function may be another one each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="modified-actions" ref={frame}>
      {children}
    </div>
  );
}

/** Drawn again only when something about it changes, because there can be hundreds, and Claude's words arrive all the time. */
const File = memo(function File({ conversationId, path, kind, lines, problem }: { readonly conversationId: string } & ModifiedFile) {
  return (
    <li>
      <button
        type="button"
        className="file"
        title="View change"
        onClick={() => {
          tell({ type: 'viewModified', conversationId, path });
        }}
      >
        <FilePath path={path} />
        <span className="details">
          {KINDS[kind]}, {describeLines(lines, kind !== 'changed')}
        </span>
      </button>
      {problem !== null && <p className="problem">{problem}</p>}
    </li>
  );
}, (one, other) => JSON.stringify(one) === JSON.stringify(other));
