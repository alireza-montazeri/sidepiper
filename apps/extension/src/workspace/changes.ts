import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { StepOutcomeSchema, type StepOutcome } from '@sidepiper/protocol';
import * as z from 'zod';
import { parseJson } from '../connection/parseJson';
import { countLines, type LineCounts } from './countLines';
import { codeOf, fileKey, hashOf, hashOfFile, isMissing, isWithoutLinks, mayWrite, placeOf, removeFile, removeIfEmpty, replaceFile, temporaryFor, type FileVersion } from './projectFiles';
import { Refusal } from './projectPath';

/** One file of a project. The root is the project folder's real path, and the other path has "/" between folders. */
export interface FileInProject {
  readonly root: string;
  readonly path: string;
}

/** One change that Claude makes to one file. */
export interface NewChange extends FileInProject {
  readonly conversation: string;
  readonly call: string;
  /** What the file holds now, or null if there is none. */
  readonly before: FileVersion | null;
  /** What it should hold, or null to delete it. */
  readonly after: Uint8Array | null;
  /** Folders to create for it, outermost first. */
  readonly newFolders: readonly string[];
  /** Asked again as the last thing before anything changes. Throws if it may not change after all. */
  readonly check: () => Promise<void>;
  /**
   * Told once the file has changed, before anything else may change and before the record is settled, which may let go of
   * it. So whatever notes the result holds it while this change is still the last one.
   */
  readonly onMade?: () => Promise<void>;
}

/** A file that differs from what it was before Claude first changed it in a conversation. */
export interface ModifiedFile {
  readonly path: string;
  readonly kind: 'new' | 'changed' | 'deleted';
  readonly lines: LineCounts;
  /** Why it couldn't be undone, and what to do about it. */
  readonly problem: string | null;
}

/** A file that someone else changed too, as it was when the user was told about it. */
export interface AlsoChanged extends FileInProject {
  /** A hash, or null if it was gone. */
  readonly now: string | null;
  /** Other conversations that changed it after this one first did, oldest first. Undoing it loses their changes. */
  readonly by: readonly string[];
  /** The user, a program or a command changed it too. Also true when the record can't tell who did. */
  readonly bySomeoneElse: boolean;
}

/** A file that other conversations changed before this one first did. Undoing it leaves their changes. */
export interface ChangedEarlier {
  readonly path: string;
  /** Oldest first. */
  readonly by: readonly string[];
}

/** What the user should know before an undo. */
export interface UndoReview {
  /** Changed by someone else, between two changes by Claude or after them. Undoing them loses that. */
  readonly changed: readonly AlsoChanged[];
  /** Open in VS Code with changes that aren't saved. They are left as they are in any case. */
  readonly unsaved: readonly string[];
  readonly earlier: readonly ChangedEarlier[];
}

export interface ReviewOptions {
  /** Whether VS Code holds changes to this file that the user hasn't saved. */
  readonly hasUnsavedChanges: (file: string) => boolean;
}

export interface UndoOptions extends ReviewOptions {
  /** Files that the user wants undone although someone else changed them too. One that has changed again since is left. */
  readonly alsoChanged?: readonly AlsoChanged[];
}

/** Changes by one conversation to one file that nobody else changed in between, as hashes. Null stands for no file. */
const TurnSchema = z.object({
  /** Counts up with every change in this window, whichever conversation makes it. */
  at: z.int().nonnegative(),
  before: z.string().nullable(),
  after: z.string().nullable(),
});
type Turn = z.infer<typeof TurnSchema>;

const EntrySchema = z.object({
  /** Also names the file with the original. */
  id: z.uuid(),
  root: z.string(),
  path: z.string(),
  /** Null if there was no file. */
  original: z.object({ hash: z.string(), mode: z.int() }).nullable(),
  /** What Claude left, as a hash. Null if it deleted the file. */
  after: z.string().nullable(),
  lines: z.union([z.object({ added: z.int(), removed: z.int() }), z.enum(['endings', 'notText', 'tooLarge'])]),
  /** Someone else changed it too, between two changes by Claude. Still written, for the extension before the turns. */
  isMixed: z.boolean(),
  /**
   * Oldest first, so that undo can name the other conversations that changed the file. Missing from a record written
   * before, and from an entry that started there, since its earlier changes can't be placed among the others.
   */
  turns: z.array(TurnSchema).optional(),
});
type Entry = z.infer<typeof EntrySchema>;

const FolderSchema = z.object({ root: z.string(), path: z.string() });

const RecordSchema = z.object({
  version: z.literal(1),
  files: z.array(EntrySchema),
  /** Folders that Claude created, outermost first. */
  folders: z.array(FolderSchema),
  /** Claude waits for each change before it makes the next, so only the last one can be asked for again. */
  lastCall: z.object({ id: z.string(), outcome: StepOutcomeSchema }).nullable(),
  /** Written before the change. If it is still there at the next start, SidePiper ended during it. */
  pending: z.object({ call: z.string(), outcome: StepOutcomeSchema, before: z.string().nullable(), entry: EntrySchema, folders: z.array(FolderSchema) }).nullable(),
});
type ChangeRecord = z.infer<typeof RecordSchema>;

const EMPTY: ChangeRecord = { version: 1, files: [], folders: [], lastCall: null, pending: null };

const RECORD = 'record.json';
/** What a record that can't be read is renamed to, before a new one takes its place. */
const DAMAGED = 'damaged-';
const PRIVATE_FOLDER = { recursive: true, mode: 0o700 } as const;

/** What is known of one conversation. */
interface Known {
  record: ChangeRecord;
  /** Its record can't be read, or an earlier one couldn't. Its originals stay, but nothing says whose they are. */
  readonly isDamaged: boolean;
  /** That record still has the name that a new one needs. */
  isInTheWay: boolean;
}

/** Why a file couldn't be undone, for the user. */
class NotUndone extends Error {}

const TRY_AGAIN = 'then undo again';

/**
 * Makes every change that Claude asks for, and keeps what is needed to take it back: the exact bytes of each file from
 * before its first change in a conversation. They are on the disk before the file changes, or nothing changes. They stay
 * in SidePiper's own folder, not in the project. Doesn't use VS Code, so it can be tested alone.
 */
export class Changes {
  readonly #storage: string;
  readonly #known = new Map<string, Known>();
  /** Why the last undo left a file, by the ID of its entry. */
  readonly #problems = new Map<string, string>();
  /** Files that were undone, and Claude doesn't know it yet. */
  readonly #undone = new Set<string>();
  /** The end of the change being made, if there is one. */
  #last: Promise<unknown> = Promise.resolve();
  /** When the last change was made, as Turn counts. */
  #lastAt = 0;

  private constructor(storage: string) {
    this.#storage = storage;
  }

  /** Finds out what became of a change that was being made when SidePiper last ended. */
  static async open(storage: string): Promise<Changes> {
    const changes = new Changes(storage);
    const names = await namesIn(storage);
    for (const name of names) if (isConversationId(name)) await changes.#load(name);
    return changes;
  }

  /** The conversations with something to keep or undo. */
  get conversations(): string[] {
    return [...this.#known.keys()];
  }

  /** Whether some changes in this conversation can't be undone, because what was noted about them can't be read. */
  isDamaged(conversation: string): boolean {
    return this.#known.get(conversation)?.isDamaged === true;
  }

  list(conversation: string): ModifiedFile[] {
    const files = this.#record(conversation).files.map(({ id, path, original, after, lines }) => {
      const kind = original === null ? ('new' as const) : after === null ? ('deleted' as const) : ('changed' as const);
      return { path, kind, lines, problem: this.#problems.get(id) ?? null };
    });
    return files.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Where they are, for looking at them. */
  files(conversation: string): (FileInProject & { readonly isDeleted: boolean })[] {
    return this.#record(conversation).files.map(({ root, path, after }) => ({ root, path, isDeleted: after === null }));
  }

  /** What the file held before Claude first changed it in this conversation. Null if there was none. */
  async original(conversation: string, file: FileInProject): Promise<Uint8Array | null> {
    const entry = this.#find(conversation, file);
    return entry?.original ? readFile(this.#originalOf(conversation, entry)) : null;
  }

  /** What a call did, if it was the last one to change something in this conversation. */
  madeBy(conversation: string, call: string): StepOutcome | null {
    const { lastCall } = this.#record(conversation);
    return lastCall?.id === call ? lastCall.outcome : null;
  }

  /**
   * Runs one change at a time, whichever conversation it comes from. What a file holds has to be read in here as well, or
   * the other change is lost.
   */
  exclusively<Result>(work: () => Promise<Result>): Promise<Result> {
    const result = this.#last.then(work);
    this.#last = result.catch(() => undefined);
    return result;
  }

  /** Call inside "exclusively". Throws a Refusal if nothing was changed because the original couldn't be kept. */
  async make(change: NewChange): Promise<void> {
    const { conversation, call, root, path, before, after, newFolders, check, onMade } = change;
    const known = this.#find(conversation, change);
    const hashBefore = before && hashOf(before.bytes);
    const hashAfter = after && hashOf(after);
    this.#lastAt += 1;
    const turn = { at: this.#lastAt, before: hashBefore, after: hashAfter };
    const isLastToChange = this.#othersOf(conversation, change).every(({ turns }) => (turns?.at(-1)?.at ?? 0) < (known?.turns?.at(-1)?.at ?? 0));
    const entry: Entry = {
      ...(known ?? { id: randomUUID(), root, path, original: before && { hash: hashOf(before.bytes), mode: before.mode }, turns: [] }),
      after: hashAfter,
      lines: { added: 0, removed: 0 },
      isMixed: known !== undefined && (known.isMixed || known.after !== hashBefore),
    };
    if (entry.turns) entry.turns = withTurn(entry.turns, turn, isLastToChange);
    const outcome = after === null ? 'deleted' : before === null ? 'created' : 'changed';
    const folders = newFolders.map((folder) => ({ root, path: folder }));
    const record = this.#record(conversation);
    let original: Uint8Array | null;
    try {
      original = known ? await this.original(conversation, change) : (before?.bytes ?? null);
    } catch (error) {
      throw new Refusal(
        `SidePiper couldn't read the copy it kept of ${path} from before your first change (the system said ${codeOf(error) ?? 'nothing more'}), so nothing was changed. Ask the user to keep or undo the changes in the Code tab, then try again.`,
      );
    }
    try {
      entry.lines = countLines(original, after);
      if (!known && before) await this.#keepOriginal(conversation, entry, before.bytes);
      await this.#save(conversation, { ...record, pending: { call, outcome, before: hashBefore, entry, folders } });
    } catch (error) {
      await this.#settle(conversation, record);
      throw cantKeep(path, error);
    }
    const file = placeOf(root, path);
    /** Someone else may make one of them first. That one is theirs, and stays when it is empty. */
    const created: typeof folders = [];
    try {
      await check();
      for (const folder of folders) {
        await mkdir(placeOf(root, folder.path));
        created.push(folder);
      }
      if (after === null) await removeFile(file, check);
      else await replaceFile(file, { bytes: after, mode: before?.mode ?? null }, { temporary: temporaryFor(file, entry.id), check });
    } catch (error) {
      await this.#settle(conversation, { ...record, folders: [...record.folders, ...created] });
      throw error;
    }
    this.#problems.delete(entry.id);
    await onMade?.();
    await this.#settle(conversation, made(record, { call, outcome, entry, folders }));
  }

  /** Changes nothing. */
  async reviewUndo(conversation: string, { hasUnsavedChanges }: ReviewOptions): Promise<UndoReview> {
    const changed: AlsoChanged[] = [];
    const unsaved: string[] = [];
    const earlier: ChangedEarlier[] = [];
    for (const entry of inOrder(this.#record(conversation).files)) {
      const { root, path, isMixed, after } = entry;
      const file = placeOf(root, path);
      const now = await hashNow(file).catch(() => null);
      if (hasUnsavedChanges(file)) {
        unsaved.push(path);
        continue;
      }
      if (isAsBefore(entry, now)) continue;
      const order = this.#orderOf(conversation, entry, now);
      if (isMixed || now !== after) changed.push({ root, path, now, by: order?.later ?? [], bySomeoneElse: order?.bySomeoneElse ?? true });
      if (order && order.earlier.length > 0) earlier.push({ path, by: order.earlier });
    }
    return { changed, unsaved, earlier };
  }

  /** The other conversations that changed this file too, and whether anyone else did. Null if a record can't tell. */
  #orderOf(conversation: string, entry: Entry, now: string | null): { later: string[]; earlier: string[]; bySomeoneElse: boolean } | null {
    const entries = [{ conversation, turns: entry.turns }, ...this.#othersOf(conversation, entry)];
    if (entries.some(({ turns }) => turns === undefined)) return null;
    const all = entries.flatMap(({ conversation: by, turns = [] }) => turns.map((turn) => ({ ...turn, by }))).sort((a, b) => a.at - b.at);
    const first = all.findIndex(({ by }) => by === conversation);
    const since = all.slice(Math.max(first, 0));
    const later = unique(since.flatMap(({ by }) => (by === conversation ? [] : [by])));
    const earlier = unique(all.slice(0, Math.max(first, 0)).map(({ by }) => by)).filter((by) => !later.includes(by));
    const isBroken = since.some((turn, index) => index > 0 && turn.before !== since[index - 1]?.after);
    return { later, earlier, bySomeoneElse: isBroken || since.at(-1)?.after !== now };
  }

  /** What every other conversation noted about this file. */
  #othersOf(conversation: string, file: FileInProject): { conversation: string; turns: readonly Turn[] | undefined }[] {
    return this.conversations.flatMap((other) => {
      const found = other === conversation ? undefined : this.#find(other, file);
      return found ? [{ conversation: other, turns: found.turns }] : [];
    });
  }

  /**
   * Brings back every file as it was before Claude first changed it in this conversation, and removes what Claude created.
   * One that can't be undone doesn't stop the others. It stays in the list, with the reason.
   */
  async undo(conversation: string, options: UndoOptions): Promise<void> {
    await this.exclusively(async () => {
      for (const entry of inOrder(this.#record(conversation).files)) {
        try {
          await this.#undoFile(conversation, entry, options);
        } catch (error) {
          this.#problems.set(entry.id, error instanceof NotUndone ? error.message : `It couldn't be changed, perhaps because another program is using it. Close it there, ${TRY_AGAIN}.`);
          continue;
        }
        this.#problems.delete(entry.id);
        this.#undone.add(undoneKey(conversation, entry));
        const record = this.#record(conversation);
        // After each file, so that a crash halfway leaves only the others in the list.
        await this.#settle(conversation, { ...record, files: record.files.filter(({ id }) => id !== entry.id) });
      }
    });
  }

  /** Whether the user undid what Claude did to this file, and Claude hasn't been told. */
  isUndone(conversation: string, file: FileInProject): boolean {
    return this.#undone.has(undoneKey(conversation, file));
  }

  /** Call once Claude has been told. */
  toldUndone(conversation: string, file: FileInProject): void {
    this.#undone.delete(undoneKey(conversation, file));
  }

  async #undoFile(conversation: string, entry: Entry, { hasUnsavedChanges, alsoChanged = [] }: UndoOptions): Promise<void> {
    const { id, root, path, original, after, isMixed } = entry;
    const file = placeOf(root, path);
    /** The same for every version of the file that may be replaced. */
    const look = async () => {
      if (!(await isWithoutLinks(file))) throw new NotUndone(`Its folder now leads somewhere else through a link. Bring the folder back, ${TRY_AGAIN}.`);
      if (hasUnsavedChanges(file)) throw new NotUndone(`It has changes in VS Code that aren't saved. Save or close the file, ${TRY_AGAIN}.`);
      return hashNow(file);
    };
    const now = await look();
    if (isAsBefore(entry, now)) return;
    const isAgreed = alsoChanged.some((other) => fileKey(other.root) === fileKey(root) && other.path === path && other.now === now);
    if ((isMixed || now !== after) && !isAgreed) {
      const order = this.#orderOf(conversation, entry, now);
      const who = order && order.later.length > 0 ? (order.bySomeoneElse ? 'in another conversation, and by you or another program' : 'in another conversation') : 'by you or another program';
      throw new NotUndone(`It was also changed ${who}, so it was left as it is. To lose those changes too, undo again and choose "Undo everything".`);
    }
    if (now !== null && !(await mayWrite(file))) throw new NotUndone(`It is read-only. Allow changes to it, ${TRY_AGAIN}.`);
    const check = async () => {
      if ((await look()) !== now) throw new NotUndone(`It has just been changed by you or another program. Look at it, ${TRY_AGAIN}.`);
    };
    if (original === null) {
      await removeFile(file, check);
      return;
    }
    const bytes = await readFile(this.#originalOf(conversation, entry)).catch(() => null);
    if (bytes === null || hashOf(bytes) !== original.hash) {
      throw new NotUndone("The copy that SidePiper kept of it is gone or damaged, so it can't be brought back. If you have a backup, take it from there.");
    }
    await mkdir(dirname(file), { recursive: true });
    await replaceFile(file, { bytes, mode: original.mode }, { temporary: temporaryFor(file, id), check });
  }

  /** The user is happy with the changes, so the originals go. */
  async keep(conversation: string): Promise<void> {
    await this.exclusively(async () => {
      await rm(this.#folderOf(conversation), { recursive: true, force: true, maxRetries: 3 });
      this.#known.delete(conversation);
    });
  }

  #record(conversation: string): ChangeRecord {
    return this.#known.get(conversation)?.record ?? EMPTY;
  }

  #find(conversation: string, { root, path }: FileInProject): Entry | undefined {
    return this.#record(conversation).files.find((entry) => fileKey(entry.root) === fileKey(root) && fileKey(entry.path) === fileKey(path));
  }

  /** Every path in SidePiper's folder starts here. Anything but an ID, such as "..", would lead elsewhere. */
  #folderOf(conversation: string): string {
    if (!isConversationId(conversation)) throw new Error("That isn't the ID of a conversation, so SidePiper left its changes alone.");
    return join(this.#storage, conversation);
  }

  #originalOf(conversation: string, { id }: Entry): string {
    return join(this.#folderOf(conversation), id);
  }

  async #load(conversation: string): Promise<void> {
    const folder = this.#folderOf(conversation);
    const names = await namesIn(folder);
    const isDamaged = names.some((name) => name.startsWith(DAMAGED));
    const { data } = RecordSchema.safeParse(names.includes(RECORD) ? parseJson(await readFile(join(folder, RECORD), 'utf8').catch(() => '')) : EMPTY);
    this.#known.set(conversation, { record: data ?? EMPTY, isDamaged: isDamaged || !data, isInTheWay: !data });
    for (const { turns = [] } of [...(data?.files ?? []), ...(data?.pending ? [data.pending.entry] : [])]) {
      for (const { at } of turns) this.#lastAt = Math.max(this.#lastAt, at);
    }
    if (data) await this.#settle(conversation, data.pending ? await afterCrash(data, data.pending) : data);
  }

  async #keepOriginal(conversation: string, entry: Entry, bytes: Uint8Array): Promise<void> {
    await mkdir(this.#folderOf(conversation), PRIVATE_FOLDER);
    await writeFile(this.#originalOf(conversation, entry), bytes, { mode: 0o600, flush: true });
  }

  /** Written next to the last one first, so that a crash halfway leaves a whole one. */
  async #save(conversation: string, record: ChangeRecord): Promise<void> {
    const file = join(this.#folderOf(conversation), RECORD);
    const known = this.#known.get(conversation);
    await mkdir(this.#folderOf(conversation), PRIVATE_FOLDER);
    if (known?.isInTheWay === true) {
      // Never written over, because the originals are still there and someone may be able to repair it.
      await rename(file, join(this.#folderOf(conversation), `${DAMAGED}${randomUUID()}.json`));
      known.isInTheWay = false;
    }
    await writeFile(`${file}.new`, JSON.stringify(record), { mode: 0o600, flush: true });
    await rename(`${file}.new`, file);
  }

  /**
   * How things are after a change, or after one that wasn't made. If it can't be noted, the note from before the change is
   * still there, and tells the same at the next start.
   */
  async #settle(conversation: string, settled: ChangeRecord): Promise<void> {
    for (const { root, path } of [...settled.folders].reverse()) await removeIfEmpty(placeOf(root, path));
    const isDamaged = this.isDamaged(conversation);
    const folder = this.#folderOf(conversation);
    if (settled.files.length === 0 && !isDamaged) {
      this.#known.delete(conversation);
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      return;
    }
    const record = { ...settled, pending: null };
    try {
      await this.#save(conversation, record);
      const used = new Set(record.files.map(({ id }) => id));
      const unused = isDamaged ? [] : (await readdir(folder)).filter((name) => name !== RECORD && !used.has(name));
      for (const name of unused) await rm(join(folder, name), { force: true });
    } catch {
      // Tried again with the next change.
    }
    this.#known.set(conversation, { record, isDamaged, isInTheWay: this.#known.get(conversation)?.isInTheWay === true });
  }
}

/** Only the system can say that the drive is full. Anything else is worded as what it is. */
function cantKeep(path: string, error: unknown): Refusal {
  const code = codeOf(error);
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return new Refusal(`SidePiper couldn't keep the original of ${path}, because the drive with VS Code's data is full, so nothing was changed. Ask the user to make space on it, then try again.`);
  }
  return new Refusal(
    `SidePiper couldn't keep the original of ${path}, so nothing was changed (the system said ${code ?? 'nothing more'}). Try it once more. If it fails again, ask the user to check that VS Code can write to its data folder.`,
  );
}

/** The record once a change is made. A file that is back to its original is no longer in it. */
function made(record: ChangeRecord, { call, outcome, entry, folders }: Omit<NonNullable<ChangeRecord['pending']>, 'before'>): ChangeRecord {
  const files = record.files.filter(({ id }) => id !== entry.id);
  if ((entry.original?.hash ?? null) !== entry.after) files.push(entry);
  return { ...record, files, folders: [...record.folders, ...folders], lastCall: { id: call, outcome }, pending: null };
}

/** The file itself tells whether the change was made before SidePiper ended. */
async function afterCrash(record: ChangeRecord, pending: NonNullable<ChangeRecord['pending']>): Promise<ChangeRecord> {
  const { entry, before, folders } = pending;
  const file = placeOf(entry.root, entry.path);
  const now = await hashOfFile(file).catch(() => null);
  // It is moved to the file's place, so as long as it is there, the change wasn't made. The user may have edited the file since.
  const isHere = await isWithoutLinks(file).catch(() => false);
  const hadBegun = isHere && (await rm(temporaryFor(file, entry.id)).then(() => true, () => false));
  const isMade = now === entry.after || (now !== before && !hadBegun);
  return isMade ? made(record, pending) : { ...record, folders: [...record.folders, ...folders], pending: null };
}

function isConversationId(name: string): boolean {
  return z.uuid().safeParse(name).success;
}

/** Null if there is no file. */
async function hashNow(file: string): Promise<string | null> {
  try {
    return await hashOfFile(file);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** Whether nothing is left to undo, as when the user has already brought the file back. */
function isAsBefore({ original }: Entry, now: string | null): boolean {
  return (original?.hash ?? null) === now;
}

/** A change right after this conversation's last one, of what it left, only moves where that one ended. */
function withTurn(turns: readonly Turn[], turn: Turn, isLastToChange: boolean): Turn[] {
  const last = turns.at(-1);
  if (last && isLastToChange && last.after === turn.before) return [...turns.slice(0, -1), { ...last, after: turn.after }];
  return [...turns, turn];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function inOrder(files: readonly Entry[]): Entry[] {
  return [...files].sort((a, b) => (a.path < b.path ? -1 : 1));
}

function undoneKey(conversation: string, { root, path }: FileInProject): string {
  return JSON.stringify([conversation, fileKey(root), fileKey(path)]);
}

/** Empty if the folder isn't there. */
async function namesIn(folder: string): Promise<string[]> {
  return readdir(folder).catch(() => []);
}
