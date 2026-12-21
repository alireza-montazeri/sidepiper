import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as z from 'zod';
import { loadDraft, saveDraft } from '../host';

/** This close to the end counts as at the end. A browser can stop a fraction of a pixel short. */
const SLACK_PX = 24;
/** Saving writes all of the panel's saved state, the unsent text included, so it isn't done for every step of a scroll. */
const SAVE_EVERY_MS = 250;

const SavedScrollSchema = z.object({ conversationId: z.string(), top: z.number(), following: z.boolean() });
type SavedScroll = z.infer<typeof SavedScrollSchema>;

const atEnd = (element: HTMLElement) => element.scrollHeight - element.scrollTop - element.clientHeight <= SLACK_PX;

/**
 * Keeps the newest text in view while the user is at the end, and leaves the view alone once they scroll up. Where
 * they were is kept while the panel is hidden. Scrolling jumps rather than glides, so nothing moves by itself.
 *
 * @param saveAs Under which name the place is kept.
 * @param conversationId Of the entries on screen, or null while there are none.
 * @param growth Changes whenever the entries on screen grow.
 * @param isShown False while hidden. Then the entries have no size, so where they are is measured again once shown.
 */
export function useFollowing(saveAs: string, conversationId: string | null, growth: string, isShown: boolean) {
  const scroller = useRef<HTMLDivElement>(null);
  const isFollowing = useRef(true);
  const shownId = useRef<string | null>(null);
  const [saved] = useState(() => SavedScrollSchema.nullable().catch(null).parse(loadDraft(saveAs) ?? null));
  const toRestore = useRef<SavedScroll | null>(saved);
  const [isBehind, setIsBehind] = useState(false);
  /** How far the end was below the top of the view, while entries are added above what is on screen. */
  const endBelowTop = useRef<number | null>(null);
  const [placeSaver] = useState(() => savingNowAndThen(saveAs));
  useEffect(
    () => () => {
      placeSaver.stop();
    },
    [placeSaver],
  );

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || conversationId === null) {
      shownId.current = null;
      return;
    }
    if (!isShown) return;
    if (shownId.current !== conversationId) {
      shownId.current = conversationId;
      const restore = toRestore.current?.conversationId === conversationId ? toRestore.current : null;
      toRestore.current = null;
      isFollowing.current = restore?.following ?? true;
      if (restore && !restore.following) element.scrollTop = restore.top;
    }
    if (endBelowTop.current !== null) element.scrollTop = element.scrollHeight - endBelowTop.current;
    else if (isFollowing.current) element.scrollTop = element.scrollHeight;
    endBelowTop.current = null;
    // Measured here as well, because text that grows moves the end without a scroll event.
    setIsBehind(!atEnd(element));
  }, [conversationId, growth, isShown]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element || shownId.current === null) return;
    isFollowing.current = atEnd(element);
    setIsBehind(!isFollowing.current);
    placeSaver.save({ conversationId: shownId.current, top: element.scrollTop, following: isFollowing.current });
  };

  const follow = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    isFollowing.current = true;
    element.scrollTop = element.scrollHeight;
    setIsBehind(false);
  }, []);

  /** Call before entries are added above, so that what is on screen stays where it is. */
  const keepPlace = useCallback(() => {
    const element = scroller.current;
    if (element) endBelowTop.current = element.scrollHeight - element.scrollTop;
  }, []);

  return { scroller, isBehind: conversationId !== null && isBehind, onScroll, follow, keepPlace };
}

/** Saves a place at once, and then at most every SAVE_EVERY_MS, the newest each time. Drawn again, the panel starts there. */
function savingNowAndThen(saveAs: string) {
  let waiting: SavedScroll | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const saveWaiting = () => {
    timer = null;
    if (!waiting) return;
    saveDraft(saveAs, waiting);
    waiting = null;
    timer = setTimeout(saveWaiting, SAVE_EVERY_MS);
  };
  return {
    save(place: SavedScroll) {
      waiting = place;
      if (timer === null) saveWaiting();
    },
    /** Saves what is waiting, as when the panel is closed. */
    stop() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (waiting) saveDraft(saveAs, waiting);
      waiting = null;
    },
  };
}
