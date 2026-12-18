import * as z from 'zod';
import type { DraftView } from '../panel/messages';

/** The key of the draft for a conversation that hasn't started yet. Every other key is a conversation's ID. */
export const NEW = 'new';

/** What is kept of the unsent messages between starts of VS Code. */
export const SavedDraftsSchema = z.record(z.string(), z.object({ text: z.string(), model: z.string().optional() }));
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
  /** Chosen for the next message of a conversation that has a model of its own. */
  model: string | undefined;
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
    for (const [key, { text, model }] of Object.entries(SavedDraftsSchema.catch({}).parse(kept.load()))) this.#drafts.set(key, { text, model });
  }

  view(key: string): DraftView {
    return { key, text: this.#drafts.get(key)?.text ?? '', textRevision: this.#textRevision };
  }

  /** Undefined if none was chosen for it. */
  modelOf(key: string): string | undefined {
    return this.#drafts.get(key)?.model;
  }

  /** From the panel, which has the text already. */
  type(key: string, text: string): void {
    this.#change(key, { text });
  }

  /** Undefined goes back to the conversation's own model. */
  choose(key: string, model: string | undefined): void {
    this.#change(key, { model });
  }

  /** The message has left the box, so the next one starts empty. */
  sent(key: string): void {
    this.#change(key, { text: '', model: undefined });
    this.#textRevision += 1;
  }

  /**
   * The text belongs to another conversation now, as when the first message started one, or the conversation is gone.
   * Text that is already there stays first. A model chosen for the old one doesn't count for the other.
   */
  move(from: string, to: string): void {
    const moving = this.#drafts.get(from);
    if (from === to || !moving) return;
    const there = this.#drafts.get(to)?.text ?? '';
    this.#drafts.delete(from);
    this.#change(to, { text: [there, moving.text].filter((text) => text.trim() !== '').join('\n\n') });
    this.#textRevision += 1;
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

  #change(key: string, change: Partial<Draft>): void {
    const draft = { text: '', model: undefined, ...this.#drafts.get(key), ...change };
    if (draft.text === '' && draft.model === undefined) this.#drafts.delete(key);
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
    this.#kept.save(Object.fromEntries([...this.#drafts].map(([key, { text, model }]) => [key, model === undefined ? { text } : { text, model }])));
  }
}
