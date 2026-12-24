import { MAX_TEXT_BYTES } from '@sidepiper/protocol';
import { useId, useRef, useState } from 'react';
import type { Accept, Box, ChatView, ChoiceView, DraftFile, DraftView, Problem } from '../../src/panel/messages';
import { blockedReason } from '../../src/workspace/blockedFiles';
import { tell } from '../host';
import { ErrorIcon } from '../shared/icons';
import { ProblemText } from '../shared/ProblemText';
import { Warning } from '../shared/Warning';
import { AttachedFiles } from './AttachedFiles';
import { describeEffort, describeModel, nameModel } from '../../src/chat/models';
import { listed } from '../../src/chat/refusals';
import { readFiles, type Picked } from './attachments';

const TOO_LONG: Problem = {
  summary: 'This message is too long.',
  nextStep: `The limit is ${MAX_TEXT_BYTES / 1024} KB of text, attached text files included. Shorten it, or send it in parts.`,
  field: null,
  actor: 'user',
  kind: 'tooLong',
};

const LABELS = { send: 'Send', sending: 'Sending…', stop: 'Stop', stopping: 'Stopping…' };

/** What a message box needs to know of its conversation. The Agents tab's box always starts a new one. */
export type ComposerChat = Pick<ChatView, 'conversation' | 'send' | 'isStopping' | 'choice'>;

interface AcceptChoice {
  readonly chosen: Accept;
  readonly offersAutoMode: boolean;
}

interface ComposerProps {
  readonly mode: Box;
  readonly chat: ComposerChat;
  /** Null where Claude can't change files. */
  readonly accept: AcceptChoice | null;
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
export function Composer({ mode, chat, accept, draft, isConnected, onSend }: ComposerProps) {
  const [text, setText] = useState(draft.text);
  const [textRevision, setTextRevision] = useState(draft.textRevision);
  /** A message that the extension hasn't mentioned yet. Until then it may not have read it. */
  const [unheardId, setUnheardId] = useState<string | null>(null);
  /** Files that were refused, and why. The others are attached. */
  const [refusals, setRefusals] = useState<readonly Problem[]>([]);
  /** For a screen reader: what was just added or removed. */
  const [filesSaid, setFilesSaid] = useState('');
  /** What is being done to files that are being attached. Null when nothing is. */
  const [progress, setProgress] = useState<string | null>(null);
  const problemId = useId();
  const dropHintId = useId();
  const box = useRef<HTMLTextAreaElement>(null);

  if (draft.textRevision !== textRevision) {
    setTextRevision(draft.textRevision);
    setText(draft.text);
  }
  if (unheardId !== null && chat.send?.id === unheardId) setUnheardId(null);

  const isSending = unheardId !== null || chat.send?.status === 'sending';
  const isWorking = chat.conversation?.status === 'working';
  const { files } = draft;
  const { model, unofferedModel } = chat.choice;
  const textFileBytes = files.reduce((total, file) => total + (file.kind === 'text' ? file.size : 0), 0);
  const isTooLong = byteLength(text, MAX_TEXT_BYTES - textFileBytes) + textFileBytes > MAX_TEXT_BYTES;
  const isPreparing = progress !== null;
  const canSend = isConnected && !isWorking && !isSending && !isPreparing && !isTooLong && (text.trim() !== '' || files.length > 0);
  const send = () => {
    if (!canSend) return;
    const id = crypto.randomUUID();
    setUnheardId(id);
    tell({ type: 'send', mode, id, key: draft.key, text });
    onSend();
  };
  const action = isSending ? 'sending' : isWorking ? (chat.isStopping ? 'stopping' : 'stop') : 'send';
  const notSent = chat.send?.status === 'failed' ? chat.send.problem : null;
  const sendProblem = isTooLong ? TOO_LONG : notSent;
  const problems = [...refusals, ...draft.refusals, ...(sendProblem ? [sendProblem] : [])];

  const attach = async (picked: readonly Picked[]) => {
    if (picked.length === 0) return;
    // The limits count the files attached before, which the extension may not have added yet.
    if (isPreparing) {
      setRefusals([{ summary: 'SidePiper is still getting files ready.', nextStep: 'Attach these once it has finished.', field: null, actor: 'user', kind: 'stillPreparing' }]);
      return;
    }
    setProgress('Reading…');
    const read = await readFiles(picked, files, setProgress);
    setProgress(null);
    setRefusals(read.problems);
    if (read.files.length === 0) return;
    tell({ type: 'attach', mode, key: draft.key, files: read.files });
    setFilesSaid(`Added ${listed(read.files.map(({ name }) => name))}.`);
  };

  return (
    <div
      className="composer"
      // VS Code keeps a drop for itself unless Shift is held, and then the panel isn't told about the drag at all.
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        // Each item can only be asked during the drop itself.
        const picked = Array.from(event.dataTransfer.items).flatMap((item) => {
          const file = item.kind === 'file' ? item.getAsFile() : null;
          return file ? [{ file, isFolder: item.webkitGetAsEntry()?.isDirectory === true }] : [];
        });
        void attach(picked);
      }}
    >
      {/* Always there, because a screen reader only announces what changes inside it. */}
      <div id={problemId} role="alert">
        {problems.length > 0 && (
          <>
            <ErrorIcon />
            <div className="problems">
              {problems.map((problem, index) => (
                <ProblemText key={index} problem={problem} canCopy={problem === notSent} />
              ))}
            </div>
          </>
        )}
      </div>
      <AttachedFiles
        files={files}
        onRemove={
          isSending
            ? null
            : (file) => {
                tell({ type: 'detach', mode, key: draft.key, id: file.id });
                setFilesSaid(`Removed ${file.name}.`);
              }
        }
        afterLast={() => box.current?.focus()}
      />
      <SecretsWarning files={files} />
      <div className={progress === null ? 'visually-hidden' : 'composer-progress'} role="status" aria-label="Files">
        {progress ?? filesSaid}
      </div>
      <textarea
        ref={box}
        aria-label="Message to Claude"
        placeholder="Ask Claude"
        value={text}
        readOnly={isSending}
        // The panel opens to write a message, and after connecting the focus would otherwise be nowhere.
        autoFocus
        rows={2}
        spellCheck
        aria-invalid={isTooLong}
        aria-describedby={problems.length > 0 ? problemId : undefined}
        onChange={(event) => {
          setText(event.target.value);
          tell({ type: 'draft', mode, key: draft.key, text: event.target.value });
        }}
        onPaste={(event) => {
          // Excel and Word put a picture of what was copied next to its text, and the text is what the user wants.
          const { clipboardData } = event;
          if (clipboardData.getData('text/plain') !== '' || clipboardData.files.length === 0) return;
          event.preventDefault();
          void attach(Array.from(clipboardData.files, (file) => ({ file, isFolder: false })));
        }}
        onKeyDown={(event) => {
          // An Enter that confirms a word in an input method, as for Japanese or Chinese, belongs to that word.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
      />
      <div className="composer-actions">
        <div className="composer-choices">
          <ModelPicker mode={mode} choice={chat.choice} draftKey={draft.key} isSending={isSending} />
          <EffortPicker mode={mode} choice={chat.choice} draftKey={draft.key} isSending={isSending} />
          {accept !== null && mode !== 'chat' && <AcceptPicker mode={mode} draftKey={draft.key} accept={accept} />}
        </div>
        <label className="attach-button" aria-disabled={isSending || isPreparing}>
          <input
            type="file"
            multiple
            className="visually-hidden"
            aria-label="Attach files"
            aria-describedby={dropHintId}
            disabled={isSending || isPreparing}
            onChange={(event) => {
              const picked = Array.from(event.target.files ?? [], (file) => ({ file, isFolder: false }));
              // So that the same file can be picked again.
              event.target.value = '';
              void attach(picked);
            }}
          />
          Attach
        </label>
        {/* Not "disabled", which would take the keyboard focus away. */}
        <button
          type="button"
          className="main-action"
          aria-disabled={action === 'send' ? !canSend : action !== 'stop'}
          onClick={(event) => {
            if (action === 'send') send();
            // Stop takes the place of Send at once, so the second click of a double click on Send lands here.
            else if (action === 'stop' && event.detail < 2 && mode !== 'agents') tell({ type: 'stop', mode });
          }}
        >
          {LABELS[action]}
        </button>
      </div>
      <p id={dropHintId} className="composer-hint">
        To drop files here, hold Shift.
      </p>
      {draft.lostFiles.length > 0 && (
        <p className="composer-note">
          VS Code closed before your message was sent, and files aren't kept: {listed(draft.lostFiles)}. Attach them again.
        </p>
      )}
      {/* Always there, because a screen reader only announces what changes inside it. */}
      <p className="composer-note" role="status">
        {unofferedModel !== null && model !== null && (
          <>
            {nameModel(unofferedModel)} isn't offered by your server any more. New conversations use {nameModel(model)}. Choose another model if you
            like.
          </>
        )}
      </p>
    </div>
  );
}

/** Claude may not read such a file by itself, but the user may attach it. By mistake is easily done. */
function SecretsWarning({ files }: { readonly files: readonly DraftFile[] }) {
  const names = files.filter(({ name }) => blockedReason(name) !== null).map(({ name }) => name);
  const [holds, it] = names.length === 1 ? ['holds', 'it'] : ['hold', 'them'];
  return (
    // Always there, because a screen reader only announces what changes inside it.
    <div role="status" aria-label="Warning">
      {names.length > 0 && (
        <Warning>
          <p>
            {listed(names)} usually {holds} passwords or keys. When you send your message, Claude and your server get {it} too. Remove {it} unless
            you want that.
          </p>
        </Warning>
      )}
    </div>
  );
}

interface PickerProps {
  readonly mode: Box;
  readonly choice: ChoiceView;
  readonly draftKey: string;
  readonly isSending: boolean;
}

/** Stands for a model whose name the user will type. No model is called this. */
const ANOTHER = 'another…';

/** Applies from the next message, so the reply being written goes on with the model it has. */
function ModelPicker({ mode, choice: { models, otherModels, takesNames, model }, draftKey, isSending }: PickerProps) {
  // One that the user typed, or that the server no longer offers, still shows while a conversation has it.
  const isListed = model === null || models.includes(model) || otherModels.includes(model);
  const others = isListed ? otherModels : [...otherModels, model];
  return (
    <select
      aria-label="Model"
      value={model ?? ''}
      disabled={model === null || isSending}
      onChange={(event) => {
        const { value } = event.target;
        // The list goes back to the model in use until the extension says that another one is chosen.
        tell(value === ANOTHER ? { type: 'askModelName', mode, key: draftKey } : { type: 'chooseModel', mode, key: draftKey, model: value });
      }}
    >
      {models.map((name) => (
        <option key={name} value={name}>
          {describeModel(name)}
        </option>
      ))}
      {others.length > 0 && (
        <optgroup label="Other models">
          {others.map((name) => (
            <option key={name} value={name}>
              {describeModel(name)}
            </option>
          ))}
        </optgroup>
      )}
      {takesNames && <option value={ANOTHER}>Another model…</option>}
    </select>
  );
}

const ACCEPTS: Record<Accept, string> = {
  manual: 'Manual accept: every change and command asks first',
  auto: 'Auto accept: changes apply at once, risky ones and commands ask first',
  autoMode: 'Auto mode: nothing asks, Claude checks each step for risks',
};

interface AcceptPickerProps {
  readonly mode: Exclude<Box, 'chat'>;
  readonly draftKey: string;
  readonly accept: AcceptChoice;
}

/** Can be used at any time, also while a message is on its way, because the next step may be one the user wants to see. */
function AcceptPicker({ mode, draftKey, accept: { chosen, offersAutoMode } }: AcceptPickerProps) {
  const offered: readonly Accept[] = offersAutoMode ? ['manual', 'auto', 'autoMode'] : ['manual', 'auto'];
  return (
    <select
      aria-label="Accept changes"
      value={chosen}
      onChange={(event) => {
        const accept = offered.find((one) => one === event.target.value);
        // The list goes back to what counts until VS Code has saved the choice, or the user has said yes to Auto mode.
        if (accept) tell({ type: 'chooseAccept', mode, key: draftKey, accept });
      }}
    >
      {offered.map((one) => (
        <option key={one} value={one}>
          {ACCEPTS[one]}
        </option>
      ))}
    </select>
  );
}

/** How hard Claude thinks. Applies from the next message too. Not there with a server that knows no effort. */
function EffortPicker({ mode, choice: { efforts, effort }, draftKey, isSending }: PickerProps) {
  if (efforts.length === 0) return null;
  const offered = effort === null || efforts.includes(effort) ? efforts : [...efforts, effort];
  return (
    <select
      aria-label="Effort"
      value={effort ?? ''}
      disabled={effort === null || isSending}
      onChange={(event) => {
        tell({ type: 'chooseEffort', mode, key: draftKey, effort: event.target.value });
      }}
    >
      {offered.map((name) => (
        <option key={name} value={name}>
          {describeEffort(name)}
        </option>
      ))}
    </select>
  );
}

const encoder = new TextEncoder();

/** As the server counts it, where it could go past the room there is. A letter takes at most three bytes, so most messages need no counting. */
function byteLength(text: string, room: number): number {
  return text.length * 3 <= room ? text.length : encoder.encode(text).length;
}
