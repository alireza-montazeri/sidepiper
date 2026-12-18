import { randomUUID } from 'node:crypto';
import { MAX_ATTACHMENTS, pictureTypeOf, type Attachment } from '@sidepiper/protocol';
import * as z from 'zod';
import type { DraftFile, DraftView } from '../panel/messages';

/** The key of the draft for a conversation that hasn't started yet. Every other key is a conversation's ID. */
export const NEW = 'new';

/**
 * What is kept of the unsent messages between starts of VS Code. Files are not: they can be large, and the user still
 * has them. Only their names are, so that the user can be told to attach them again.
 */
export const SavedDraftsSchema = z.record(
  z.string(),
  z.object({ text: z.string(), model: z.string().optional(), lostFiles: z.array(z.string()).optional() }),
);
export type SavedDrafts = z.infer<typeof SavedDraftsSchema>;

/** Something kept between starts of VS Code. */
export interface Kept<Value> {
  load(): Value;
  /** May fail without a word. Losing it only loses what was kept. */
  save(value: Value): void;
}

/** Typing changes a draft with every key, and each save writes all of them. */
const SAVE_DELAY_MS = 300;

/** A file as it will be sent, and as the panel shows it. */
interface Attached {
  readonly id: string;
  readonly attachment: Attachment;
  readonly size: number;
}

interface Draft {
  text: string;
  /** Chosen for the next message of a conversation that has a model of its own. */
  model: string | undefined;
  files: readonly Attached[];
  lostFiles: readonly string[];
}

const EMPTY: Draft = { text: '', model: undefined, files: [], lostFiles: [] };

/**
 * The unsent message of each conversation, so that text and files never end up in another one. The panel holds what is
 * being typed, and tells this about every change.
 */
export class Drafts {
  readonly #kept: Kept<SavedDrafts>;
  readonly #drafts = new Map<string, Draft>();
  #textRevision = 0;
  #saveTimer: NodeJS.Timeout | undefined;

  constructor(kept: Kept<SavedDrafts>) {
    this.#kept = kept;
    for (const [key, { text, model, lostFiles = [] }] of Object.entries(SavedDraftsSchema.catch({}).parse(kept.load()))) {
      this.#drafts.set(key, { text, model, files: [], lostFiles });
    }
  }

  view(key: string): DraftView {
    const { text, files, lostFiles } = this.#drafts.get(key) ?? EMPTY;
    return { key, text, textRevision: this.#textRevision, files: files.map(viewOf), lostFiles: [...lostFiles] };
  }

  /** Undefined if none was chosen for it. */
  modelOf(key: string): string | undefined {
    return this.#drafts.get(key)?.model;
  }

  /** In the order they were attached. */
  filesOf(key: string): Attachment[] {
    return (this.#drafts.get(key)?.files ?? []).map(({ attachment }) => attachment);
  }

  /** From the panel, which has the text already. */
  type(key: string, text: string): void {
    this.#change(key, { text });
  }

  /** Undefined goes back to the conversation's own model. */
  choose(key: string, model: string | undefined): void {
    this.#change(key, { model });
  }

  /**
   * The panel has checked them already. A picture that isn't what it says is left out all the same, because only checked
   * pictures go back to the panel to be shown. So are files past the limit.
   */
  attach(key: string, attachments: readonly Attachment[]): void {
    const { files } = this.#drafts.get(key) ?? EMPTY;
    const added = attachments.flatMap((attachment) => {
      const bytes = attachment.kind === 'picture' ? Buffer.from(attachment.data, 'base64') : null;
      if (bytes && pictureTypeOf(bytes) !== (attachment.kind === 'picture' ? attachment.type : null)) return [];
      return [{ id: randomUUID(), attachment, size: bytes?.length ?? Buffer.byteLength(attachment.kind === 'text' ? attachment.text : '') }];
    });
    this.#change(key, { files: [...files, ...added].slice(0, MAX_ATTACHMENTS), lostFiles: [] });
  }

  detach(key: string, id: string): void {
    const { files } = this.#drafts.get(key) ?? EMPTY;
    this.#change(key, { files: files.filter((file) => file.id !== id) });
  }

  /** The message has left the box, so the next one starts empty. */
  sent(key: string): void {
    this.#change(key, EMPTY);
    this.#textRevision += 1;
  }

  /**
   * Text and files belong to another conversation now, as when the first message started one, or the conversation is
   * gone. What is already there stays first. A model chosen for the old one doesn't count for the other.
   */
  move(from: string, to: string): void {
    const moving = this.#drafts.get(from);
    if (from === to || !moving) return;
    const there = this.#drafts.get(to) ?? EMPTY;
    this.#drafts.delete(from);
    this.#change(to, {
      text: [there.text, moving.text].filter((text) => text.trim() !== '').join('\n\n'),
      files: [...there.files, ...moving.files].slice(0, MAX_ATTACHMENTS),
      lostFiles: [...there.lostFiles, ...moving.lostFiles],
    });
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
    const draft = { ...EMPTY, ...this.#drafts.get(key), ...change };
    const isEmpty = draft.text === '' && draft.model === undefined && draft.files.length === 0 && draft.lostFiles.length === 0;
    if (isEmpty) this.#drafts.delete(key);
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
    const saved: SavedDrafts = {};
    for (const [key, { text, model, files, lostFiles }] of this.#drafts) {
      const lost = [...lostFiles, ...files.map(({ attachment }) => attachment.name)];
      saved[key] = { text, ...(model !== undefined && { model }), ...(lost.length > 0 && { lostFiles: lost }) };
    }
    this.#kept.save(saved);
  }
}

function viewOf({ id, attachment, size }: Attached): DraftFile {
  if (attachment.kind === 'text') return { kind: 'text', id, name: attachment.name, size };
  return { kind: 'picture', id, name: attachment.name, type: attachment.type, size, data: attachment.data };
}
