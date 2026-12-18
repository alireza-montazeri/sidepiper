import type { HistoryItem } from '@sidepiper/protocol';
import { memo } from 'react';
import { ErrorIcon } from '../shared/icons';

const SPEAKERS = { user: 'You', assistant: 'Claude' } as const;

/** Finished entries don't change, so each is drawn once. */
export const Entry = memo(function Entry({ item, id }: { readonly item: HistoryItem; readonly id: string }) {
  switch (item.kind) {
    case 'user':
    case 'assistant':
      return (
        <article className={`entry ${item.kind}`} aria-labelledby={id}>
          <p id={id} className="speaker">
            {SPEAKERS[item.kind]}
          </p>
          <div className="text">{item.text}</div>
        </article>
      );
    case 'note':
      return (
        <article className="entry note" aria-label="Note">
          <p>{item.text}</p>
        </article>
      );
    case 'error':
      return (
        <article className="entry error" aria-label="Problem">
          <ErrorIcon />
          <p>{item.text}</p>
        </article>
      );
  }
});
