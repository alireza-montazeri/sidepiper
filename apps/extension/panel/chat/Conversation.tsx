import type { HistoryItem, SessionMode, Skill } from '@sidepiper/protocol';
import { useDeferredValue, useEffect, useId, useRef, useState } from 'react';
import * as z from 'zod';
import type { Accept, DraftView, PanelState } from '../../src/panel/messages';
import type { OpenAt } from '../agents/AgentsTab';
import { AppCard } from '../code/AppCard';
import { announcementOf, ApprovalCard } from '../code/ApprovalCard';
import { FolderNeeded } from '../code/FolderNeeded';
import { ModifiedFiles } from '../code/ModifiedFiles';
import { loadDraft, saveDraft, tell, usePanel, type TabSnapshot } from '../host';
import { ProblemText } from '../shared/ProblemText';
import { Composer } from './Composer';
import { ConversationList } from './ConversationList';
import { Entry } from './Entry';
import { useFollowing } from './following';
import { Markdown } from './Markdown';

/**
 * Characters of text drawn when a conversation opens, and again each time the user asks for earlier entries. Drawing a
 * whole history of 10 MB took VS Code 11 seconds, and the panel couldn't be used meanwhile. Markdown made to be slow
 * takes about 130 ms for this much (D-28).
 */
const DRAWN_AT_ONCE = 50_000;

/** In a chat, Claude has nothing to use them on. */
const NO_SKILLS: readonly Skill[] = [];

/** As much of DRAWN_AT_ONCE as a step counts for. It is one short line, but a conversation can have thousands. */
const STEP_LENGTH = 100;

/** The entries from `from` on are drawn. `length` is how many entries there were when that was last looked at. */
const DrawnSchema = z.object({ conversationId: z.string(), from: z.number().int().nonnegative(), length: z.number().int().nonnegative() });
type Drawn = z.infer<typeof DrawnSchema>;

/** Claude Code tries up to 10 times, for about 3 minutes, before it gives up. */
const RETRYING = "Claude can't reach Anthropic right now, so it tries again";

/** Until the extension has said otherwise. It always does with its first message. */
const NO_DRAFT: DraftView = { key: 'new', text: '', textRevision: 0, files: [], lostFiles: [], refusals: [] };

/** A conversation that the user chose somewhere else, and where the keyboard goes once it shows. */
export interface Opening {
  readonly id: string;
  readonly at: OpenAt;
}

interface ConversationProps {
  /** The Chat or the Code tab. Each has conversations of its own. */
  readonly mode?: SessionMode;
  /** False while another tab is in front. The conversation stays drawn then, but can't be measured or scrolled. */
  readonly isShown?: boolean;
  readonly opening?: Opening | null;
  /** The conversation chosen somewhere else shows now, with the keyboard where it was meant to go. */
  readonly onOpened?: () => void;
}

/** One conversation. Everything in it comes from the extension, which keeps it while the panel is hidden. */
export function Conversation({ mode = 'chat', isShown = true, opening = null, onOpened }: ConversationProps) {
  const { state, [mode]: tab } = usePanel();
  if (!state) return null;
  if (mode === 'code' && state.folder !== 'ready') return <FolderNeeded why={state.folder} />;
  return <Shown {...tab} mode={mode} state={state} isShown={isShown} opening={opening} onOpened={onOpened} />;
}

interface ShownProps extends TabSnapshot, Required<Omit<ConversationProps, 'onOpened'>> {
  readonly state: PanelState;
  readonly onOpened: (() => void) | undefined;
}

function Shown({ mode, state: { [mode]: chat, connection, work, accept, skills }, entries, announcements, draft, isShown, opening, onOpened }: ShownProps) {
  const { conversation, notice } = chat;
  const { approval, modified, apps } = mode === 'code' ? work : { approval: null, modified: null, apps: [] };
  const [isListOpen, setListOpen] = useState(() => loadDraft(`${mode}.list`) === true);
  // Both tabs are in the page at once, so their entries can't share IDs.
  const entryId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const toggleList = (open: boolean) => {
    setListOpen(open);
    saveDraft(`${mode}.list`, open);
  };
  useSeeing(mode === 'code' && isShown && !isListOpen && approval ? approval.id : null);
  const items = conversation && entries?.conversationId === conversation.id ? entries.items : null;
  const { from, drawEarlier } = useDrawn(`${mode}.drawn`, conversation && items ? { conversationId: conversation.id, items } : null);
  const writing = items ? (conversation?.partial ?? '') : '';
  // Words can arrive faster than the screen is drawn. Then React may skip the text in between. But a finished reply
  // comes with no text being written, and the old text must go at once, or the reply shows twice.
  const deferredWriting = useDeferredValue(writing);
  const partial = writing === '' ? '' : deferredWriting;
  // A reply can take minutes to start, and the user must see that something is happening.
  const isThinking = items !== null && conversation?.status === 'working' && partial === '';
  // Shown also below text that will start over, because Claude can retry for minutes.
  const retry = items !== null && conversation?.status === 'working' ? conversation.retry : null;
  const { scroller, isBehind, onScroll, follow, keepPlace } = useFollowing(
    `${mode}.scroll`,
    items && conversation ? conversation.id : null,
    `${from}:${items?.length}:${partial.length}:${isThinking}:${retry?.attempt}`,
    isShown && !isListOpen,
  );

  /** Where the user goes on, so that the keyboard isn't nowhere. */
  const goToMessageBox = () => frame.current?.querySelector<HTMLElement>('.composer textarea')?.focus();

  const isOpened = opening !== null && isShown && conversation?.id === opening.id && items !== null;
  useEffect(() => {
    if (!isOpened) return;
    if (isListOpen) {
      // The conversation is hidden behind the list, and the keyboard can't go there.
      toggleList(false);
      return;
    }
    // Onto the question itself, not onto one of its buttons, so that a key pressed once more answers nothing.
    const question = opening.at === 'question' ? frame.current?.querySelector<HTMLElement>('.work .approval') : null;
    if (question) question.focus();
    else goToMessageBox();
    onOpened?.();
  });

  const showEarlier = () => {
    keepPlace();
    // The button goes away with the last of them, and the keyboard focus would be nowhere.
    if (drawEarlier() === 0) scroller.current?.focus({ preventScroll: true });
  };

  return (
    <div className="conversation" ref={frame}>
      <div className="chat-tools">
        <button
          type="button"
          className="secondary"
          ref={listButton}
          aria-expanded={isListOpen}
          onClick={() => {
            toggleList(!isListOpen);
          }}
        >
          Conversations
        </button>
        {conversation && !isListOpen && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              tell({ type: 'newConversation', mode });
            }}
          >
            New conversation
          </button>
        )}
      </div>
      {isListOpen && (
        <ConversationList
          mode={mode}
          onDone={(how) => {
            toggleList(false);
            // Where the user goes on: writing in the conversation they chose, or where they came from.
            if (how === 'opened') goToMessageBox();
            else listButton.current?.focus();
          }}
        />
      )}
      {notice && !isListOpen && (
        <div className="chat-notice">
          <ProblemText problem={notice} />
        </div>
      )}
      <div className="entries-frame" hidden={isListOpen}>
        {/* Focusable, so that the keyboard can scroll it. */}
        <div className="entries" role="region" aria-label="Conversation" tabIndex={0} ref={scroller} onScroll={onScroll}>
          {!conversation ? (
            <Welcome mode={mode} accept={accept.code} />
          ) : items ? (
            <>
              {from > 0 && (
                <button type="button" className="secondary show-earlier" onClick={showEarlier}>
                  Show earlier messages
                </button>
              )}
              {items.slice(from).map((item, index) => (
                <Entry key={from + index} item={item} id={`${entryId}-${from + index}`} mode={mode} conversationId={conversation.id} />
              ))}
            </>
          ) : (
            <p className="loading">{loadingWords(connection.status)}</p>
          )}
          {partial && <Writing text={partial} />}
          {retry ? (
            <p className="thinking">{`${RETRYING}: ${String(retry.attempt)} of ${String(retry.of)}.`}</p>
          ) : (
            isThinking && <p className="thinking">{approval ? 'Claude waits for your answer.' : 'Claude is working…'}</p>
          )}
        </div>
        {isBehind && (
          <button
            type="button"
            className="to-newest"
            onClick={() => {
              follow();
              // The button is gone now, and the keyboard focus would be nowhere.
              scroller.current?.focus({ preventScroll: true });
            }}
          >
            Go to newest
          </button>
        )}
      </div>
      {/* Without the count, so that it is said once, not at every try. */}
      <div className="visually-hidden" role="status" aria-label="Reply">
        {retry && `${RETRYING}.`}
      </div>
      {/* Finished entries only, said once. The text being written would be read out word by word. */}
      <div className="visually-hidden" role="log" aria-label="New messages">
        {announcements.map(({ id, text }) => (
          <p key={id}>{text}</p>
        ))}
      </div>
      {mode === 'code' && (
        <>
          <div className="visually-hidden" role="status" aria-label="Question">
            {approval && announcementOf(approval)}
          </div>
          <div className="work" hidden={isListOpen}>
            {modified && <ModifiedFiles key={modified.conversationId} modified={modified} onGone={goToMessageBox} />}
            {apps.map((app) => (
              <AppCard key={app.id} app={app} onGone={goToMessageBox} />
            ))}
            {approval && <ApprovalCard key={approval.id} approval={approval} onGone={goToMessageBox} isConnected={connection.status === 'connected'} />}
          </div>
        </>
      )}
      <div className="composer-frame" hidden={isListOpen}>
        <Composer
          key={(draft ?? NO_DRAFT).key}
          mode={mode}
          chat={chat}
          // In Chat, Claude has no files to change.
          accept={mode === 'code' ? { chosen: accept.code, offersAutoMode: accept.offersAutoMode } : null}
          skills={mode === 'code' ? skills : NO_SKILLS}
          draft={draft ?? NO_DRAFT}
          isConnected={connection.status === 'connected'}
          onSend={follow}
        />
      </div>
    </div>
  );
}

/** A conversation loads only through the connection, and the extension loads it again by itself once that is back. */
function loadingWords(connection: PanelState['connection']['status']): string {
  const cantReach = "SidePiper can't load this conversation while it can't reach your server.";
  switch (connection) {
    case 'connecting':
    case 'connected':
      return 'Loading the conversation…';
    case 'reconnecting':
      return `${cantReach} It keeps trying, and the conversation loads by itself once it can. The notice above says what you can do.`;
    case 'stopped':
    case 'notConnected':
      return `${cantReach} Do what the notice above says, and the conversation then loads by itself.`;
  }
}

/** Tells the extension which question's card is on screen, so that VS Code tells the user about any other (D-87). */
function useSeeing(id: string | null) {
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (told.current === id) return;
    told.current = id;
    tell({ type: 'seeing', approvalId: id });
  }, [id]);
  useEffect(
    () => () => {
      if (told.current !== null) tell({ type: 'seeing', approvalId: null });
    },
    [],
  );
}

/**
 * Which entries are drawn. Those on screen stay there as new ones arrive, but at least the newest are drawn, also when the
 * history comes back shorter. When more arrive at once than is drawn at first, as after a reconnect, only the newest are.
 */
function useDrawn(saveAs: string, shown: { readonly conversationId: string; readonly items: readonly HistoryItem[] } | null) {
  const [drawn, setDrawn] = useState<Drawn | null>(() => DrawnSchema.nullable().catch(null).parse(loadDraft(saveAs) ?? null));
  if (!shown) return { from: 0, drawEarlier: () => 0 };
  const { conversationId, items } = shown;
  const newest = startOfNewest(items, items.length);
  const isKept = drawn?.conversationId === conversationId && (items.length <= drawn.length + 1 || newest < drawn.length);
  const from = isKept ? Math.min(drawn.from, newest) : newest;
  if (drawn?.conversationId !== conversationId || drawn.from !== from || drawn.length !== items.length) {
    setDrawn({ conversationId, from, length: items.length });
  }

  const drawEarlier = () => {
    const earlier = { conversationId, from: startOfNewest(items, from), length: items.length };
    setDrawn(earlier);
    saveDraft(saveAs, earlier satisfies Drawn);
    return earlier.from;
  };
  return { from, drawEarlier };
}

/** Where the newest entries before `end` start that together have about DRAWN_AT_ONCE characters. At least one. */
function startOfNewest(items: readonly HistoryItem[], end: number): number {
  let start = end;
  let characters = 0;
  while (start > 0) {
    characters += lengthOf(items[start - 1]);
    if (characters > DRAWN_AT_ONCE && start < end) break;
    start -= 1;
  }
  return start;
}

function lengthOf(item: HistoryItem | undefined): number {
  if (!item) return 0;
  return item.kind === 'step' ? STEP_LENGTH : item.text.length;
}

/** The reply that Claude is writing right now. */
function Writing({ text }: { readonly text: string }) {
  const id = useId();
  return (
    <article className="entry assistant" aria-labelledby={id} aria-busy="true">
      <p id={id} className="speaker">
        Claude
      </p>
      <div className="text">
        <Markdown text={text} />
      </div>
    </article>
  );
}

const WELCOMES: Record<SessionMode, { readonly title: string; readonly text: string }> = {
  chat: { title: 'Ask Claude anything', text: "Claude can search the web. In Chat, it doesn't see the files of your project." },
  code: {
    title: 'Ask Claude about your project',
    text: 'Claude can read, change, create and delete files in the folder you have open, except those that usually hold passwords or keys.',
  },
};

const ACCEPT_MEANS: Record<Accept, string> = {
  manual: 'SidePiper asks before every change and every command. You can look at changes and undo them.',
  auto: 'Changes apply at once, and you can look at them and undo them. SidePiper asks before anything risky.',
  autoMode:
    'In Auto mode, Claude changes files and runs commands without asking you. Its own safety check stops what looks risky, but it can miss something. You can look at changes and undo them, but not what a command did.',
};

function Welcome({ mode, accept }: { readonly mode: SessionMode; readonly accept: Accept }) {
  const { title, text } = WELCOMES[mode];
  return (
    <div className="welcome">
      <h2>{title}</h2>
      <p>
        {text}
        {mode === 'code' && ` ${ACCEPT_MEANS[accept]}`}
      </p>
      <p>Enter sends your message. Shift+Enter starts a new line.</p>
    </div>
  );
}
