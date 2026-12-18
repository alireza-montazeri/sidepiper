import { MAX_TEXT_BYTES } from '@sidepiper/protocol';
import { useEffect, useState } from 'react';
import * as z from 'zod';
import type { ChatView, Problem } from '../../src/panel/messages';
import { loadDraft, saveDraft, tell } from '../host';
import { ErrorIcon } from '../shared/icons';
import { ProblemText } from '../shared/ProblemText';

const PROBLEM_ID = 'message-problem';

/** What was typed, and the name of the message it was sent as while that is still on its way. */
const MessageDraftSchema = z.object({ text: z.string(), sentAs: z.string().nullable() });
type MessageDraft = z.infer<typeof MessageDraftSchema>;

const TOO_LONG: Problem = {
  summary: 'This message is too long.',
  nextStep: `The limit is ${MAX_TEXT_BYTES / 1024} KB of text. Shorten it, or send it in parts.`,
  field: null,
};

const LABELS = { send: 'Send', sending: 'Sending…', stop: 'Stop', stopping: 'Stopping…' };

interface Sending {
  readonly id: string;
  /** The extension has mentioned it. Until then it may not have read the message yet. */
  readonly isKnown: boolean;
}

interface ComposerProps {
  readonly chat: ChatView;
  readonly isConnected: boolean;
  /** The user has sent a message, and wants to see what follows. */
  readonly onSend: () => void;
}

/** The message box. What is typed stays until the server has accepted it, also while the panel is hidden. */
export function Composer({ chat, isConnected, onSend }: ComposerProps) {
  const [resumed] = useState(() => resume(MessageDraftSchema.catch({ text: '', sentAs: null }).parse(loadDraft('message')), chat));
  const [text, setText] = useState(resumed.text);
  const [sending, setSending] = useState<Sending | null>(resumed.sending);

  if (sending) {
    const outcome = chat.send?.id === sending.id ? chat.send : null;
    if (outcome?.status === 'accepted') {
      setText('');
      setSending(null);
    } else if (outcome?.status === 'failed') {
      setSending(null);
    } else if (outcome && !sending.isKnown) {
      setSending({ id: sending.id, isKnown: true });
    } else if (!outcome && sending.isKnown) {
      // Forgotten, as when another server is used now. Whether it arrived is unknown, so the text stays.
      setSending(null);
    }
  }

  useEffect(() => {
    saveDraft('message', { text, sentAs: sending?.id ?? null } satisfies MessageDraft);
  }, [text, sending]);

  const isWorking = chat.conversation?.status === 'working';
  const isTooLong = byteLength(text) > MAX_TEXT_BYTES;
  const canSend = isConnected && !isWorking && sending === null && !isTooLong && text.trim() !== '';
  const send = () => {
    if (!canSend) return;
    const id = crypto.randomUUID();
    setSending({ id, isKnown: false });
    tell({ type: 'send', id, text });
    onSend();
  };
  const mode = sending ? 'sending' : isWorking ? (chat.isStopping ? 'stopping' : 'stop') : 'send';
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
        readOnly={sending !== null}
        // The panel opens to write a message, and after connecting the focus would otherwise be nowhere.
        autoFocus
        rows={2}
        spellCheck
        aria-invalid={isTooLong}
        aria-describedby={problem ? PROBLEM_ID : undefined}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={(event) => {
          // An Enter that confirms a word in an input method, as for Japanese or Chinese, belongs to that word.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
      />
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
  );
}

/** Picks up after the panel was drawn again, and learns what became of a message that was on its way. */
function resume(draft: MessageDraft, chat: ChatView): { text: string; sending: Sending | null } {
  const outcome = draft.sentAs !== null && chat.send?.id === draft.sentAs ? chat.send : null;
  if (outcome?.status === 'accepted') return { text: '', sending: null };
  if (outcome?.status === 'sending') return { text: draft.text, sending: { id: outcome.id, isKnown: true } };
  // Failed, or unknown because VS Code started again since. Then it may not have been sent.
  return { text: draft.text, sending: null };
}

const encoder = new TextEncoder();

/** As the server counts it. A letter takes at most three bytes, so most messages need no counting. */
function byteLength(text: string): number {
  return text.length * 3 <= MAX_TEXT_BYTES ? text.length : encoder.encode(text).length;
}
