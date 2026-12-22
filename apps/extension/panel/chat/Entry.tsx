import type { Attached, HistoryItem, SessionMode } from '@sidepiper/protocol';
import { memo } from 'react';
import { Step } from '../code/Step';
import { visible } from '../../src/text/visible';
import { usePicture } from '../host';
import { Markdown } from './Markdown';
import { ProblemEntry } from './ProblemEntry';

const SPEAKERS = { user: 'You', assistant: 'Claude' } as const;

interface EntryProps {
  readonly item: HistoryItem;
  readonly id: string;
  readonly mode: SessionMode;
  readonly conversationId: string;
}

/** Finished entries don't change, so each is drawn once. A step is drawn again when it ends. */
export const Entry = memo(function Entry({ item, id, mode, conversationId }: EntryProps) {
  switch (item.kind) {
    case 'user':
    case 'assistant':
      return (
        <article className={`entry ${item.kind}`} aria-labelledby={id}>
          <p id={id} className="speaker">
            {SPEAKERS[item.kind]}
          </p>
          {item.kind === 'user' && item.attachments && <SentFiles mode={mode} conversationId={conversationId} files={item.attachments} />}
          {/* What the user typed is shown as typed. */}
          <div className="text">{item.kind === 'assistant' ? <Markdown text={item.text} /> : item.text}</div>
        </article>
      );
    case 'note':
      return (
        <article className="entry note" aria-label="Note">
          <p>{visible(item.text)}</p>
        </article>
      );
    case 'error':
      return <ProblemEntry item={item} />;
    case 'step':
      return <Step step={item} />;
  }
});

interface SentFilesProps extends Pick<EntryProps, 'mode' | 'conversationId'> {
  readonly files: readonly Attached[];
}

function SentFiles({ files, ...from }: SentFilesProps) {
  return (
    <ul className="sent-files" aria-label="Files">
      {files.map((file, index) => (
        <li key={file.kind === 'picture' ? file.id : index}>
          {file.kind === 'picture' ? <SentPicture {...from} picture={file} /> : <span className="file-name">{visible(file.name)}</span>}
        </li>
      ))}
    </ul>
  );
}

interface SentPictureProps extends Pick<EntryProps, 'mode' | 'conversationId'> {
  readonly picture: Extract<Attached, { kind: 'picture' }>;
}

/** Loaded from the server when it is first drawn. Until then, and if that fails, its name stands in for it. */
function SentPicture({ mode, conversationId, picture }: SentPictureProps) {
  const { id } = picture;
  const name = visible(picture.name);
  const shown = usePicture(mode, conversationId, id);
  switch (shown.status) {
    case 'shown':
      return <img src={`data:${shown.type};base64,${shown.data}`} alt={name} />;
    case 'loading':
      return <span className="file-name">{name} (loading…)</span>;
    case 'failed':
      return <span className="file-name">{name} (couldn't be shown)</span>;
  }
}
