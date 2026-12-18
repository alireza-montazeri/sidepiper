import { useLayoutEffect, useRef } from 'react';
import type { DraftFile } from '../../src/panel/messages';

interface AttachedFilesProps {
  readonly files: readonly DraftFile[];
  /** Null while a message is on its way, because the files go with it. */
  readonly onRemove: ((file: DraftFile) => void) | null;
  /** Where the keyboard goes once the last file is removed. */
  readonly afterLast: () => void;
}

/** The files that go with the next message. A picture shows small, as the extension handed it over after checking it. */
export function AttachedFiles({ files, onRemove, afterLast }: AttachedFilesProps) {
  const list = useRef<HTMLUListElement>(null);
  /** A file that was removed, so that the next one can take the focus once the extension has removed it. Otherwise it would be nowhere. */
  const removed = useRef<{ readonly index: number; readonly count: number } | null>(null);

  useLayoutEffect(() => {
    if (removed.current === null || files.length >= removed.current.count) return;
    const { index } = removed.current;
    removed.current = null;
    const next = list.current?.querySelectorAll<HTMLButtonElement>('button.remove')[Math.min(index, files.length - 1)];
    if (next) next.focus();
    else afterLast();
  });

  if (files.length === 0) return null;
  return (
    <ul className="attached" aria-label="Attached files" ref={list}>
      {files.map((file, index) => (
        <li key={file.id} className={file.kind}>
          {file.kind === 'picture' ? <img src={`data:${file.type};base64,${file.data}`} alt="" /> : <span className="text-mark" aria-hidden="true" />}
          <span className="name">{file.name}</span>
          <span className="size">{sizeOf(file.size)}</span>
          <button
            type="button"
            className="secondary remove"
            aria-label={`Remove ${file.name}`}
            aria-disabled={onRemove === null}
            onClick={() => {
              if (!onRemove) return;
              removed.current = { index, count: files.length };
              onRemove(file);
            }}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
