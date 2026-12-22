import type { Approval, Work } from './panel/messages';
import { visible } from './text/visible';
import { names } from './workspace/answer';
import type { Approvals, OpenQuestion } from './workspace/approvals';
import type { Changes, UndoReview } from './workspace/changes';

/** A change to look at in VS Code's before-and-after view. Null stands for no file. */
export interface ShownChange {
  /** Relative to the project, with "/" between folders. */
  readonly path: string;
  readonly before: Uint8Array | null;
  /** The file as it is now, or what it would become. */
  readonly after: { readonly root: string } | Uint8Array | null;
  readonly isText: boolean;
}

/** A question with several ways to go ahead. The first is the one that loses the least. */
export interface Choice {
  readonly message: string;
  readonly detail: string;
  readonly actions: readonly string[];
}

export interface ChangesControlOptions {
  readonly changes: Changes;
  readonly approvals: Approvals;
  readonly hasUnsavedChanges: (file: string) => boolean;
  /** Whether Claude may still change something in this conversation. */
  readonly isBusy: (conversation: string) => boolean;
  /** Whether a command or an app has run in this conversation. Undo doesn't cover what it did. */
  readonly commandsRan: (conversation: string) => boolean;
  /** Empty if it has none yet, null if the server doesn't list it. */
  readonly titleOf: (conversation: string) => string | null;
  /** Settles with the action the user chose, or null if they cancelled. */
  readonly choose: (question: Choice) => Promise<string | null>;
  readonly showChange: (change: ShownChange) => void;
  readonly onChange: () => void;
}

/** Only what the card shows. */
function approvalOf(question: OpenQuestion): Approval {
  const { id, kind } = question;
  if (kind === 'run' || kind === 'start') return { id, kind, command: question.command, seconds: kind === 'run' ? question.seconds : null };
  return { id, kind, path: question.path, why: question.why, lines: question.lines };
}

const UNDO_ALL = 'Undo all';
const UNDO_REST = 'Undo the rest';
const UNDO_EVERYTHING = 'Undo everything';

/** What the user sees and does about the changes that Claude makes: decide, look, keep and undo. */
export class ChangesControl {
  readonly #options: ChangesControlOptions;
  /** What came of what the user did last, until they go on. */
  #result: { readonly conversation: string; readonly text: string } | null = null;
  #isUndoing = false;

  constructor(options: ChangesControlOptions) {
    this.#options = options;
  }

  /**
   * @param conversation The one that is open.
   * @param gone Those with changes that the server doesn't have. Only the user lets go of originals, never a server, so
   * they show while no conversation is open.
   */
  view(conversation: string | null, gone: readonly string[]): Omit<Work, 'apps'> {
    const { approvals, changes, isBusy, commandsRan } = this.#options;
    const question = conversation === null ? null : approvals.of(conversation);
    // After the last file is undone, nothing but the words about it is left.
    const shown = conversation ?? gone[0] ?? this.#result?.conversation;
    const files = shown === undefined ? [] : changes.list(shown);
    const isDamaged = shown !== undefined && changes.isDamaged(shown);
    const result = this.#result?.conversation === shown ? (this.#result?.text ?? null) : null;
    const isEmpty = files.length === 0 && !isDamaged && result === null;
    return {
      approval: question && approvalOf(question),
      modified:
        shown === undefined || isEmpty
          ? null
          : { conversationId: shown, isGone: conversation === null, files, isDamaged, result, isBusy: this.#isUndoing || isBusy(shown), commandsRan: commandsRan(shown) },
      asking: approvals.conversations,
    };
  }

  answer(id: string, isAllowed: boolean, forConversation: boolean): void {
    this.#options.approvals.answer(id, isAllowed && forConversation ? 'forConversation' : isAllowed);
  }

  /** What the user is asked about, exactly as it would be written. */
  showApproval(id: string): void {
    const question = this.#options.approvals.find(id);
    if (question && 'path' in question) this.#options.showChange({ path: question.path, before: question.before, after: question.after, isText: question.lines !== 'notText' });
  }

  async showModified(conversation: string, path: string): Promise<void> {
    const { changes, showChange } = this.#options;
    const file = changes.files(conversation).find((known) => known.path === path);
    const listed = changes.list(conversation).find((known) => known.path === path);
    if (!file || !listed) return;
    try {
      showChange({ path, before: await changes.original(conversation, file), after: file.isDeleted ? null : { root: file.root }, isText: listed.lines !== 'notText' });
    } catch {
      this.#tell(conversation, `SidePiper couldn't read the copy it kept of ${visible(path)}. Open the file itself to look at it.`);
    }
  }

  async keep(conversation: string): Promise<void> {
    this.#result = null;
    try {
      await this.#options.changes.keep(conversation);
      this.#options.onChange();
    } catch {
      this.#tell(conversation, "SidePiper couldn't delete the copies it kept, perhaps because another program is using them. Your files are fine. Choose Keep all again in a moment.");
    }
  }

  #tell(conversation: string, text: string): void {
    this.#result = { conversation, text };
    this.#options.onChange();
  }

  /** The user goes on with something else, so what came of the last undo is old. */
  goOn(): void {
    this.#result = null;
  }

  /** Asks first, naming the files that someone else changed too. */
  async undo(conversation: string): Promise<void> {
    const { changes, hasUnsavedChanges, isBusy, commandsRan, titleOf, choose, onChange } = this.#options;
    const count = changes.list(conversation).length;
    if (this.#isUndoing || isBusy(conversation) || count === 0) return;
    this.#isUndoing = true;
    try {
      const review = await changes.reviewUndo(conversation, { hasUnsavedChanges });
      const choice = await choose(questionAbout(count, review, commandsRan(conversation), titleOf));
      // The user may have sent a message since, in spite of the question.
      if (choice === null || isBusy(conversation)) return;
      await changes.undo(conversation, { hasUnsavedChanges, alsoChanged: choice === UNDO_EVERYTHING ? review.changed : [] });
      const left = changes.list(conversation).length;
      this.#result = { conversation, text: resultOf(count - left, left) };
    } finally {
      this.#isUndoing = false;
      onChange();
    }
  }
}

function questionAbout(count: number, { changed, unsaved, earlier }: UndoReview, commandsRan: boolean, titleOf: (conversation: string) => string | null): Choice {
  const detail = ['Files go back to exactly how they were before Claude changed them. Files that Claude created are deleted.'];
  if (commandsRan) detail.push("A command that ran in this conversation may be why a file changed afterwards. Undo doesn't cover what commands did.");
  for (const [conversation, paths] of byConversation(changed)) {
    detail.push(`${nameOf(titleOf(conversation))} also changed ${listed(paths)} after this one did. If you undo ${itOrThem(paths)} too, those changes are lost for good.`);
  }
  const bySomeoneElse = changed.filter((file) => file.bySomeoneElse).map(({ path }) => path);
  if (bySomeoneElse.length > 0) {
    detail.push(`You or another program also changed ${listed(bySomeoneElse)}. If you undo ${itOrThem(bySomeoneElse)} too, those changes are lost for good.`);
  }
  for (const [conversation, paths] of byConversation(earlier)) {
    detail.push(`${nameOf(titleOf(conversation))} changed ${listed(paths)} before this one did. Those changes stay.`);
  }
  if (unsaved.length > 0) {
    detail.push(`${listed(unsaved)} ${unsaved.length === 1 ? 'has' : 'have'} changes that aren't saved, and will be left as ${unsaved.length === 1 ? 'it is' : 'they are'}. Save first if you want to undo that too.`);
  }
  const hasRest = count > changed.length + unsaved.length;
  return {
    message: 'Undo what Claude changed in this conversation?',
    detail: detail.join('\n\n'),
    actions: changed.length === 0 ? [UNDO_ALL] : hasRest ? [UNDO_REST, UNDO_EVERYTHING] : [UNDO_EVERYTHING],
  };
}

/** Each other conversation, oldest change first, with the files it changed too. */
function byConversation(files: readonly { readonly path: string; readonly by: readonly string[] }[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const { path, by } of files) for (const conversation of by) found.set(conversation, [...(found.get(conversation) ?? []), path]);
  return found;
}

function nameOf(title: string | null): string {
  if (title === null) return 'Another conversation';
  return title === '' ? 'An untitled conversation' : `The conversation "${visible(title)}"`;
}

function itOrThem(paths: readonly string[]): string {
  return paths.length === 1 ? 'it' : 'them';
}

function listed(paths: readonly string[]): string {
  return names(paths.map(visible));
}

function resultOf(undone: number, left: number): string {
  const files = (count: number) => (count === 1 ? '1 file' : `${String(count)} files`);
  if (left === 0) return `Undone. ${files(undone)} ${undone === 1 ? 'is' : 'are'} as before Claude changed ${undone === 1 ? 'it' : 'them'}.`;
  const could = undone === 0 ? 'Nothing was undone.' : `${files(undone)} undone.`;
  return `${could} ${files(left)} couldn't be. The list says why, and what to do.`;
}
