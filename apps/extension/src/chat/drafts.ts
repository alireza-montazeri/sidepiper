import * as z from 'zod';
import type { DraftView } from '../panel/messages';

/** The key of the draft for a conversation that hasn't started yet. Every other key is a conversation's ID. */
export const NEW = 'new';

/** What is kept of the unsent messages between starts of VS Code. */
export const SavedDraftsSchema = z.record(z.string(), z.object({ text: z.string() }));
export type SavedDrafts = z.infer<typeof SavedDraftsSchema>;

/** Something kept between starts of VS Code. */
export interface Kept<Value> {
  load(): Value;
  /** May fail without a word. Losing it only loses what was kept. */
  save(value: Value): void;
}

/** Typing changes a draft with every key, and each save writes all of them. */
const SAVE_DELAY_MS = 300;

interface Draft {
  text: string;
}

/**
 * The unsent message of each conversation, so that text never ends up in another one. The panel holds what is being
 * typed, and tells this about every change.
 */
export class Drafts {
  readonly #kept: Kept<SavedDrafts>;
  readonly #drafts = new Map<string, Draft>();
  #textRevision = 0;
  #saveTimer: NodeJS.Timeout | undefined;

  constructor(kept: Kept<SavedDrafts>) {
    this.#kept = kept;
    for (const [key, { text }] of Object.entries(SavedDraftsSchema.catch({}).parse(kept.load()))) this.#drafts.set(key, { text });
  }

  view(key: string): DraftView {
    return { key, text: this.#drafts.get(key)?.text ?? '', textRevision: this.#textRevision };
  }

  /** From the panel, which has the text already. */
  type(key: string, text: string): void {
    this.#change(key, { text });
  }

  /** The extension changes the text, so the panel has to take it over. */
  replace(key: string, text: string): void {
    this.#change(key, { text });
    this.#textRevision += 1;
  }

  /**
   * The draft belongs to another conversation now, as when the first message started one, or the conversation is gone.
   * Text that is already there stays first.
   */
  move(from: string, to: string): void {
    const moving = this.#drafts.get(from);
    if (from === to || !moving) return;
    const there = this.#drafts.get(to)?.text ?? '';
    this.#drafts.delete(from);
    this.replace(to, [there, moving.text].filter((text) => text.trim() !== '').join('\n\n'));
  }

  drop(key: string): void {
    if (this.#drafts.delete(key)) this.#saveSoon();
  }

  /** Forgets the drafts of conversations that aren't among these. The one for a new conversation stays. */
  keepOnly(ids: ReadonlySet<string>): void {
    for (const key of this.#drafts.keys()) if (key !== NEW && !ids.has(key)) this.drop(key);
  }

  /** Saves what is waiting, as VS Code closes. */
  close(): void {
    if (this.#saveTimer === undefined) return;
    clearTimeout(this.#saveTimer);
    this.#save();
  }

  #change(key: string, draft: Draft): void {
    if (draft.text === '') this.#drafts.delete(key);
    else this.#drafts.set(key, draft);
    this.#saveSoon();
  }

  #saveSoon(): void {
    if (this.#saveTimer !== undefined) return;
    this.#saveTimer = setTimeout(() => {
      this.#save();
    }, SAVE_DELAY_MS);
  }

  #save(): void {
    this.#saveTimer = undefined;
    this.#kept.save(Object.fromEntries([...this.#drafts].map(([key, { text }]) => [key, { text }])));
  }
}
