import { randomUUID } from 'node:crypto';
import { MAX_ATTACHMENTS, pictureTypeOf, type Attachment } from '@sidepiper/protocol';
import * as z from 'zod';
import type { Problem } from '../connection/problems';
import type { DraftFile, DraftView } from '../panel/messages';
import { refusal, tooManyFiles } from './refusals';

/** The key of the draft for a conversation that hasn't started yet. Every other key is a conversation's ID. */
export const NEW = 'new';

/**
 * What is kept of the unsent messages between starts of VS Code. Files are not: they can be large, and the user still
 * has them. Only their names are, so that the user can be told to attach them again.
 */
export const SavedDraftsSchema = z.record(
  z.string(),
  z.object({ text: z.string(), model: z.string().optional(), effort: z.string().optional(), lostFiles: z.array(z.string()).optional() }),
);
export type SavedDrafts = z.infer<typeof SavedDraftsSchema>;

/** Something kept between starts of VS Code. */
export interface Kept<Value> {
  load(): Value;
  /** May fail without a word. Losing it only loses what was kept. */
  save(value: Value): void;
}

/** Only what was chosen. */
export interface Chosen {
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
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
  /** Chosen for the next message, and different from what it would use otherwise. The same goes for the effort. */
  model: string | undefined;
  effort: string | undefined;
  files: readonly Attached[];
  lostFiles: readonly string[];
  /** Files left out since the panel let them through. Only until the next change of the files, and never saved. */
  refusals: readonly Problem[];
}

const EMPTY: Draft = { text: '', model: undefined, effort: undefined, files: [], lostFiles: [], refusals: [] };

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
    for (const [key, { text, model, effort, lostFiles = [] }] of Object.entries(SavedDraftsSchema.catch({}).parse(kept.load()))) {
      this.#drafts.set(key, { text, model, effort, files: [], lostFiles, refusals: [] });
    }
  }

  view(key: string): DraftView {
    const { text, files, lostFiles, refusals } = this.#drafts.get(key) ?? EMPTY;
    return { key, text, textRevision: this.#textRevision, files: files.map(viewOf), lostFiles: [...lostFiles], refusals: [...refusals] };
  }

  chosenFor(key: string): Chosen {
    const { model, effort } = this.#drafts.get(key) ?? EMPTY;
    return { model, effort };
  }

  /** In the order they were attached. */
  filesOf(key: string): Attachment[] {
    return (this.#drafts.get(key)?.files ?? []).map(({ attachment }) => attachment);
  }

  /** From the panel, which has the text already. */
  type(key: string, text: string): void {
    this.#change(key, { text });
  }

  /** Undefined goes back to what the conversation would use otherwise. What isn't mentioned stays. */
  choose(key: string, chosen: Chosen): void {
    this.#change(key, chosen);
  }

  /**
   * The panel has checked them already. A picture that isn't what it says is refused all the same, because only checked
   * pictures go back to the panel to be shown. So are files past the limit, which a second attach can bring before the
   * panel has heard of the first.
   */
  attach(key: string, attachments: readonly Attachment[]): void {
    const { files } = this.#drafts.get(key) ?? EMPTY;
    const refusals: Problem[] = [];
    const added = attachments.flatMap((attachment): Attached[] => {
      if (attachment.kind === 'text') return [{ id: randomUUID(), attachment, size: Buffer.byteLength(attachment.text) }];
      const bytes = Buffer.from(attachment.data, 'base64');
      if (pictureTypeOf(bytes) !== attachment.type) {
        refusals.push(refusal(`"${attachment.name}" isn't the picture it says it is, so it wasn't attached.`, 'Attach it again, or a screenshot of it.'));
        return [];
      }
      // Base64 can be written in more than one way, and the panel takes only one: so both see what was checked here.
      return [{ id: randomUUID(), attachment: { ...attachment, data: bytes.toString('base64') }, size: bytes.length }];
    });
    const { kept, leftOut } = upToLimit([...files, ...added]);
    this.#change(key, { files: kept, lostFiles: [], refusals: [...refusals, ...leftOut] });
  }

  detach(key: string, id: string): void {
    const { files } = this.#drafts.get(key) ?? EMPTY;
    this.#change(key, { files: files.filter((file) => file.id !== id), refusals: [] });
  }

  /** The message has left the box, so the next one starts empty. */
  sent(key: string): void {
    this.#change(key, EMPTY);
    this.#textRevision += 1;
  }

  /**
   * Text and files belong to another conversation now, as when the first message started one, or the conversation is
   * gone. What is already there stays first. A model or an effort chosen for the old one doesn't count for the other.
   */
  move(from: string, to: string): void {
    const moving = this.#drafts.get(from);
    if (from === to || !moving) return;
    const there = this.#drafts.get(to) ?? EMPTY;
    this.#drafts.delete(from);
    const { kept, leftOut } = upToLimit([...there.files, ...moving.files]);
    this.#change(to, {
      text: [there.text, moving.text].filter((text) => text.trim() !== '').join('\n\n'),
      files: kept,
      lostFiles: [...there.lostFiles, ...moving.lostFiles],
      refusals: leftOut,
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
    const isChosen = draft.model !== undefined || draft.effort !== undefined;
    const isEmpty = draft.text === '' && !isChosen && draft.files.length === 0 && draft.lostFiles.length === 0 && draft.refusals.length === 0;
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
    for (const [key, { text, model, effort, files, lostFiles }] of this.#drafts) {
      const lost = [...lostFiles, ...files.map(({ attachment }) => attachment.name)];
      saved[key] = { text, ...(model !== undefined && { model }), ...(effort !== undefined && { effort }), ...(lost.length > 0 && { lostFiles: lost }) };
    }
    this.#kept.save(saved);
  }
}

/** The first files, up to the limit for one message, and a refusal that names the rest. */
function upToLimit(files: readonly Attached[]): { kept: readonly Attached[]; leftOut: Problem[] } {
  const rest = files.slice(MAX_ATTACHMENTS).map(({ attachment }) => attachment.name);
  return { kept: files.slice(0, MAX_ATTACHMENTS), leftOut: rest.length > 0 ? [tooManyFiles(rest)] : [] };
}

function viewOf({ id, attachment, size }: Attached): DraftFile {
  if (attachment.kind === 'text') return { kind: 'text', id, name: attachment.name, size };
  return { kind: 'picture', id, name: attachment.name, type: attachment.type, size, data: attachment.data };
}
