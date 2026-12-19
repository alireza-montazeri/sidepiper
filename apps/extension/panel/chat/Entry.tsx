import type { Attached, HistoryItem } from '@sidepiper/protocol';
import { memo } from 'react';
import { usePicture } from '../host';
import { ErrorIcon } from '../shared/icons';
import { Markdown } from './Markdown';

const SPEAKERS = { user: 'You', assistant: 'Claude' } as const;

/** Finished entries don't change, so each is drawn once. */
export const Entry = memo(function Entry({ item, id, conversationId }: { readonly item: HistoryItem; readonly id: string; readonly conversationId: string }) {
  switch (item.kind) {
    case 'user':
    case 'assistant':
      return (
        <article className={`entry ${item.kind}`} aria-labelledby={id}>
          <p id={id} className="speaker">
            {SPEAKERS[item.kind]}
          </p>
          {item.kind === 'user' && item.attachments && <SentFiles conversationId={conversationId} files={item.attachments} />}
          {/* What the user typed is shown as typed. */}
          <div className="text">{item.kind === 'assistant' ? <Markdown text={item.text} /> : item.text}</div>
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
    case 'step':
      return null;
  }
});

function SentFiles({ conversationId, files }: { readonly conversationId: string; readonly files: readonly Attached[] }) {
  return (
    <ul className="sent-files" aria-label="Files">
      {files.map((file, index) => (
        <li key={file.kind === 'picture' ? file.id : index}>
          {file.kind === 'picture' ? <SentPicture conversationId={conversationId} picture={file} /> : <span className="file-name">{file.name}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Loaded from the server when it is first drawn. Until then, and if that fails, its name stands in for it. */
function SentPicture({ conversationId, picture: { id, name } }: { readonly conversationId: string; readonly picture: Extract<Attached, { kind: 'picture' }> }) {
  const picture = usePicture(conversationId, id);
  switch (picture.status) {
    case 'shown':
      return <img src={`data:${picture.type};base64,${picture.data}`} alt={name} />;
    case 'loading':
      return <span className="file-name">{name} (loading…)</span>;
    case 'failed':
      return <span className="file-name">{name} (couldn't be shown)</span>;
  }
}
