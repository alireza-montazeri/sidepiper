import type { HistoryItem } from '@sidepiper/protocol';
import { useDeferredValue, useState } from 'react';
import * as z from 'zod';
import type { PanelState } from '../../src/panel/messages';
import { loadDraft, saveDraft, tell, usePanel, type PanelSnapshot } from '../host';
import { ProblemText } from '../shared/ProblemText';
import { Composer } from './Composer';
import { Entry } from './Entry';
import { useFollowing } from './following';
import { Markdown } from './Markdown';

/**
 * Characters of text drawn when a conversation opens, and again each time the user asks for earlier entries. Drawing a
 * whole history of 10 MB took VS Code 11 seconds, and the panel couldn't be used meanwhile. Markdown made to be slow
 * takes about 130 ms for this much (D-28).
 */
const DRAWN_AT_ONCE = 50_000;

/** The entries from `from` on are drawn. `length` is how many entries there were when that was last looked at. */
const DrawnSchema = z.object({ conversationId: z.string(), from: z.number().int().nonnegative(), length: z.number().int().nonnegative() });
type Drawn = z.infer<typeof DrawnSchema>;

/**
 * The Chat tab: one conversation. Everything in it comes from the extension, which keeps it while the panel is hidden.
 *
 * @param isShown False while another tab is in front. Chat stays drawn then, but can't be measured or scrolled.
 */
export function Conversation({ isShown = true }: { readonly isShown?: boolean }) {
  const { state, entries, announcements } = usePanel();
  return state && <Chat state={state} entries={entries} announcements={announcements} isShown={isShown} />;
}

interface ChatProps extends Omit<PanelSnapshot, 'state'> {
  readonly state: PanelState;
  readonly isShown: boolean;
}

function Chat({ state: { chat, connection }, entries, announcements, isShown }: ChatProps) {
  const { conversation, notice } = chat;
  const items = conversation && entries?.conversationId === conversation.id ? entries.items : null;
  const { from, drawEarlier } = useDrawn(conversation && items ? { conversationId: conversation.id, items } : null);
  const writing = items ? (conversation?.partial ?? '') : '';
  // Words can arrive faster than the screen is drawn. Then React may skip the text in between. But a finished reply
  // comes with no text being written, and the old text must go at once, or the reply shows twice.
  const deferredWriting = useDeferredValue(writing);
  const partial = writing === '' ? '' : deferredWriting;
  // A reply can take minutes to start, and the user must see that something is happening.
  const isThinking = items !== null && conversation?.status === 'working' && partial === '';
  const { scroller, isBehind, onScroll, follow, keepPlace } = useFollowing(
    items && conversation ? conversation.id : null,
    `${from}:${items?.length}:${partial.length}:${isThinking}`,
    isShown,
  );

  const showEarlier = () => {
    keepPlace();
    // The button goes away with the last of them, and the keyboard focus would be nowhere.
    if (drawEarlier() === 0) scroller.current?.focus({ preventScroll: true });
  };

  return (
    <div className="conversation">
      {conversation && (
        <div className="chat-tools">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              tell({ type: 'newConversation' });
            }}
          >
            New conversation
          </button>
        </div>
      )}
      {notice && (
        <div className="chat-notice">
          <ProblemText problem={notice} />
        </div>
      )}
      <div className="entries-frame">
        {/* Focusable, so that the keyboard can scroll it. */}
        <div className="entries" role="region" aria-label="Conversation" tabIndex={0} ref={scroller} onScroll={onScroll}>
          {!conversation ? (
            <Welcome />
          ) : items ? (
            <>
              {from > 0 && (
                <button type="button" className="secondary show-earlier" onClick={showEarlier}>
                  Show earlier messages
                </button>
              )}
              {items.slice(from).map((item, index) => (
                <Entry key={from + index} item={item} id={`entry-${from + index}`} />
              ))}
            </>
          ) : (
            <p className="loading">Loading the conversation…</p>
          )}
          {partial && <Writing text={partial} />}
          {isThinking && <p className="thinking">Claude is working…</p>}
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
      {/* Finished entries only, said once. The text being written would be read out word by word. */}
      <div className="visually-hidden" role="log" aria-label="New messages">
        {announcements.map(({ id, text }) => (
          <p key={id}>{text}</p>
        ))}
      </div>
      <Composer chat={chat} isConnected={connection.status === 'connected'} onSend={follow} />
    </div>
  );
}

/**
 * Which entries are drawn. Those on screen stay there as new ones arrive, but at least the newest are drawn, also when the
 * history comes back shorter. When more arrive at once than is drawn at first, as after a reconnect, only the newest are.
 */
function useDrawn(shown: { readonly conversationId: string; readonly items: readonly HistoryItem[] } | null) {
  const [drawn, setDrawn] = useState<Drawn | null>(() => DrawnSchema.nullable().catch(null).parse(loadDraft('drawn') ?? null));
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
    saveDraft('drawn', earlier satisfies Drawn);
    return earlier.from;
  };
  return { from, drawEarlier };
}

/** Where the newest entries before `end` start that together have about DRAWN_AT_ONCE characters. At least one. */
function startOfNewest(items: readonly HistoryItem[], end: number): number {
  let start = end;
  let characters = 0;
  while (start > 0) {
    characters += items[start - 1]?.text.length ?? 0;
    if (characters > DRAWN_AT_ONCE && start < end) break;
    start -= 1;
  }
  return start;
}

/** The reply that Claude is writing right now. */
function Writing({ text }: { readonly text: string }) {
  return (
    <article className="entry assistant" aria-labelledby="entry-writing" aria-busy="true">
      <p id="entry-writing" className="speaker">
        Claude
      </p>
      <div className="text">
        <Markdown text={text} />
      </div>
    </article>
  );
}

function Welcome() {
  return (
    <div className="welcome">
      <h2>Ask Claude anything</h2>
      <p>Claude can search the web. In Chat, it doesn't see the files of your project.</p>
      <p>Enter sends your message. Shift+Enter starts a new line.</p>
    </div>
  );
}
