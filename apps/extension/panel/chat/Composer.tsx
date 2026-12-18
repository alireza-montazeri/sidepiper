import { MAX_TEXT_BYTES } from '@sidepiper/protocol';
import { useState } from 'react';
import type { ChatView, DraftView, Problem } from '../../src/panel/messages';
import { tell } from '../host';
import { ErrorIcon } from '../shared/icons';
import { ProblemText } from '../shared/ProblemText';
import { describeModel, nameModel } from './models';

const PROBLEM_ID = 'message-problem';

const TOO_LONG: Problem = {
  summary: 'This message is too long.',
  nextStep: `The limit is ${MAX_TEXT_BYTES / 1024} KB of text. Shorten it, or send it in parts.`,
  field: null,
};

const LABELS = { send: 'Send', sending: 'Sending…', stop: 'Stop', stopping: 'Stopping…' };

interface ComposerProps {
  readonly chat: ChatView;
  /** Of the open conversation. Give the Composer its key, so that another conversation gets a Composer of its own. */
  readonly draft: DraftView;
  readonly isConnected: boolean;
  /** The user has sent a message, and wants to see what follows. */
  readonly onSend: () => void;
}

/**
 * The message box of one conversation. The extension keeps what is typed until the server has accepted it, also while
 * the panel is hidden and while another conversation is open.
 */
export function Composer({ chat, draft, isConnected, onSend }: ComposerProps) {
  const [text, setText] = useState(draft.text);
  const [textRevision, setTextRevision] = useState(draft.textRevision);
  /** A message that the extension hasn't mentioned yet. Until then it may not have read it. */
  const [unheardId, setUnheardId] = useState<string | null>(null);

  if (draft.textRevision !== textRevision) {
    setTextRevision(draft.textRevision);
    setText(draft.text);
  }
  if (unheardId !== null && chat.send?.id === unheardId) setUnheardId(null);

  const isSending = unheardId !== null || chat.send?.status === 'sending';
  const isWorking = chat.conversation?.status === 'working';
  const isTooLong = byteLength(text) > MAX_TEXT_BYTES;
  const canSend = isConnected && !isWorking && !isSending && !isTooLong && text.trim() !== '';
  const send = () => {
    if (!canSend) return;
    const id = crypto.randomUUID();
    setUnheardId(id);
    tell({ type: 'send', id, key: draft.key, text });
    onSend();
  };
  const mode = isSending ? 'sending' : isWorking ? (chat.isStopping ? 'stopping' : 'stop') : 'send';
  const problem = isTooLong ? TOO_LONG : chat.send?.status === 'failed' ? chat.send.problem : null;

  return (
    <div className="composer">
      {/* Always there, because a screen reader only announces what changes inside it. */}
      <div id={PROBLEM_ID} role="alert">
        {problem && (
          <>
            <ErrorIcon />
            <ProblemText problem={problem} />
          </>
        )}
      </div>
      <textarea
        aria-label="Message to Claude"
        placeholder="Ask Claude"
        value={text}
        readOnly={isSending}
        // The panel opens to write a message, and after connecting the focus would otherwise be nowhere.
        autoFocus
        rows={2}
        spellCheck
        aria-invalid={isTooLong}
        aria-describedby={problem ? PROBLEM_ID : undefined}
        onChange={(event) => {
          setText(event.target.value);
          tell({ type: 'draft', key: draft.key, text: event.target.value });
        }}
        onKeyDown={(event) => {
          // An Enter that confirms a word in an input method, as for Japanese or Chinese, belongs to that word.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
      />
      <div className="composer-actions">
        <ModelPicker chat={chat} draftKey={draft.key} isSending={isSending} />
        {/* Not "disabled", which would take the keyboard focus away. */}
        <button
          type="button"
          className="main-action"
          aria-disabled={mode === 'send' ? !canSend : mode !== 'stop'}
          onClick={(event) => {
            if (mode === 'send') send();
            // Stop takes the place of Send at once, so the second click of a double click on Send lands here.
            else if (mode === 'stop' && event.detail < 2) tell({ type: 'stop' });
          }}
        >
          {LABELS[mode]}
        </button>
      </div>
      {/* Always there, because a screen reader only announces what changes inside it. */}
      <p className="composer-note" role="status">
        {chat.unofferedModel !== null && chat.model !== null && (
          <>
            {nameModel(chat.unofferedModel)} isn't offered by your server any more. New conversations use {nameModel(chat.model)}. Choose another
            model if you like.
          </>
        )}
      </p>
    </div>
  );
}

interface ModelPickerProps {
  readonly chat: ChatView;
  readonly draftKey: string;
  readonly isSending: boolean;
}

/** Applies from the next message, so the reply being written goes on with the model it has. */
function ModelPicker({ chat: { models, model }, draftKey, isSending }: ModelPickerProps) {
  // One the server doesn't offer can't be chosen again, but a conversation may still have it.
  const offered = model === null || models.includes(model) ? models : [...models, model];
  return (
    <select
      aria-label="Model"
      value={model ?? ''}
      disabled={model === null || isSending}
      onChange={(event) => {
        tell({ type: 'chooseModel', key: draftKey, model: event.target.value });
      }}
    >
      {offered.map((name) => (
        <option key={name} value={name}>
          {describeModel(name)}
        </option>
      ))}
    </select>
  );
}

const encoder = new TextEncoder();

/** As the server counts it. A letter takes at most three bytes, so most messages need no counting. */
function byteLength(text: string): number {
  return text.length * 3 <= MAX_TEXT_BYTES ? text.length : encoder.encode(text).length;
}
