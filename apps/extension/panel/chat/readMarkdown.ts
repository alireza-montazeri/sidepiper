import { Hooks, Lexer, Tokenizer, type MarkedToken, type Token, type Tokens } from 'marked';

/**
 * Longer replies show as plain text. Even with the limits below, text made to be slow can take the reader about 1.3 ms
 * for each 1,000 characters on a fast computer, and the panel waits for it (D-28).
 */
const MAX_LENGTH = 50_000;
/**
 * Deeper than this shows as plain text. A line counts its quote and list marks, and half the columns of space before the
 * last one, because a list in a list is indented by at least two. The reader's time grows with the depth (D-28), and
 * 3,000 `>` on one line crash it.
 */
const MAX_NESTING = 16;
/**
 * Each line of a list costs the reader more the longer the list is so far, because it copies the item so far, and the
 * deeper the line is, because it does that again for each list the line is in. Each line counts all of the list before
 * it, times its depth, and this is the most for a reply (D-28).
 */
const MAX_LIST_WORK = 100_000_000;
/**
 * Marks that can start emphasis or a strikethrough, times the length of the text they are in, for a whole reply. For each
 * such mark the reader looks ahead for one that ends it, so text full of them takes a time that grows with its square
 * (D-28). Past this, the rest of the reply shows those marks as written.
 */
const MAX_EMPHASIS_WORK = 1_000_000;
/** Deeper than this, drawing takes long and nobody can read it anyway. A list in a list adds about two. */
const MAX_DEPTH = 64;

const LIST_MARK = /(?:[-*+]|\d{1,9}[.)])(?=[ \t\r\n]|$)/y;
/** `_` inside a word, as in snake_case, can't start emphasis. */
const EMPHASIS_OPENER = /[*~]+(?=\S)|(?<![\p{L}\p{N}])_+(?=\S)/gu;
const EMPHASIS_MARK = /[*_~]/g;

/** A new reply is read twice: to be drawn, and to be read out by a screen reader. */
const recentlyRead = new Map<string, readonly MarkedToken[] | null>();
const KEPT = 8;

/**
 * Claude's Markdown, as marked reads it. Null means: show it as plain text, because it is too long, nested too deeply,
 * would keep the reader busy too long, or the reader failed. Only the reader is used. Drawing is the panel's own, so
 * nothing here ever becomes HTML.
 */
export function readMarkdown(text: string): readonly MarkedToken[] | null {
  const known = recentlyRead.get(text);
  if (known !== undefined) return known;
  const read = readNow(text);
  recentlyRead.set(text, read);
  for (const oldest of recentlyRead.keys()) {
    if (recentlyRead.size <= KEPT) break;
    recentlyRead.delete(oldest);
  }
  return read;
}

function readNow(text: string): readonly MarkedToken[] | null {
  if (text.length > MAX_LENGTH || isSlowToRead(text)) return null;
  let tokens: Token[];
  try {
    // A single new line starts a new line, as in a GitHub comment. Claude writes lists of lines that way.
    tokens = Lexer.lex(text, {
      gfm: true,
      breaks: true,
      tokenizer: new QuickTokenizer(),
      hooks: emphasisWithin(text),
    });
  } catch {
    return null;
  }
  // No extensions are used, so every token is one of marked's own kinds. The same holds for the casts below.
  const known = tokens as MarkedToken[];
  return depthOf(known) > MAX_DEPTH ? null : known;
}

/**
 * Inside a list, marked reads a paragraph one line at a time, and at each line tries a heading underlined on a later
 * line, reading on to the end of the paragraph. Only the first line can start one, so the others aren't tried (D-28).
 */
class QuickTokenizer extends Tokenizer {
  override lheading(src: string): Tokens.Heading | undefined {
    return this.lexer.state.lastToken?.type === 'text' ? undefined : super.lheading(src);
  }
}

/**
 * marked hands each piece of inline text to emStrongMask before it looks for emphasis in it. It calls it without these
 * hooks as `this`, so what is left of the budget is kept here. None when the whole reply can't use up the budget,
 * because with the hook marked does more for every piece of text.
 */
function emphasisWithin(reply: string): Hooks | null {
  if (openersIn(reply) * reply.length <= MAX_EMPHASIS_WORK) return null;
  let left = MAX_EMPHASIS_WORK;
  const hooks = new Hooks();
  hooks.emStrongMask = (text) => {
    const work = openersIn(text) * text.length;
    if (work <= left) {
      left -= work;
      return text;
    }
    // The same length, because marked takes positions from it. Without marks, it has no emphasis to look for.
    return text.replace(EMPHASIS_MARK, '+');
  };
  return hooks;
}

function openersIn(text: string): number {
  let openers = 0;
  for (const [run] of text.matchAll(EMPHASIS_OPENER)) openers += run.length;
  return openers;
}

/** Whether the way its lines start would keep the reader busy: nested too deeply, or in lists that go on too long. */
function isSlowToRead(text: string): boolean {
  let listWork = 0;
  /** Where the current list began, and where the text of its last item starts and how deep that item is. */
  let list: { readonly start: number; itemColumn: number; nesting: number } | null = null;
  let isAfterBlank = false;
  for (let start = 0; start < text.length; ) {
    const line = lineStart(text, start);
    if (line.nesting > MAX_NESTING) return true;
    if (line.isBlank) {
      isAfterBlank = true;
    } else {
      if (line.itemColumn !== null) {
        list ??= { start, itemColumn: line.itemColumn, nesting: line.nesting };
        list.itemColumn = line.itemColumn;
        list.nesting = line.nesting;
      } else if (list && isAfterBlank && line.indent < list.itemColumn) {
        // Indented for the item, or straight after it, a line goes on with it. After an empty line, it ends the list.
        list = null;
      }
      if (list) {
        listWork += (start - list.start) * list.nesting;
        if (listWork > MAX_LIST_WORK) return true;
      }
      isAfterBlank = false;
    }
    const end = text.indexOf('\n', start);
    if (end === -1) break;
    start = end + 1;
  }
  return false;
}

interface LineStart {
  /** How deeply the line can be nested at most. Space after the last mark doesn't nest anything. */
  readonly nesting: number;
  readonly isBlank: boolean;
  /** Columns of space before the first character. */
  readonly indent: number;
  /** Where the text of a list item that starts on this line begins, or null. */
  readonly itemColumn: number | null;
}

function lineStart(text: string, start: number): LineStart {
  let column = 0;
  let marks = 0;
  let columnOfLastMark = 0;
  let indent: number | null = null;
  let itemColumn: number | null = null;
  let at = start;
  for (; at < text.length; at++) {
    const char = text[at];
    if (char === ' ') {
      column += 1;
      continue;
    }
    if (char === '\t') {
      column += 4 - (column % 4);
      continue;
    }
    indent ??= column;
    LIST_MARK.lastIndex = at;
    const length = char === '>' ? 1 : (LIST_MARK.exec(text)?.[0].length ?? 0);
    if (length === 0) break;
    marks += 1;
    columnOfLastMark = column;
    column += length;
    at += length - 1;
    // Counted with the space after it, which only moves the text further in.
    itemColumn = char === '>' ? itemColumn : column + 1;
  }
  const isBlank = at >= text.length || text[at] === '\n' || text[at] === '\r';
  return { nesting: marks === 0 ? 0 : marks + columnOfLastMark / 2, isBlank: isBlank && marks === 0, indent: indent ?? column, itemColumn };
}

function depthOf(tokens: readonly MarkedToken[]): number {
  let deepest = 0;
  for (const token of tokens) {
    deepest = Math.max(deepest, 1 + depthOf(inside(token)));
    if (deepest > MAX_DEPTH) break;
  }
  return deepest;
}

/** What a token holds. */
export function inside(token: MarkedToken): readonly MarkedToken[] {
  switch (token.type) {
    case 'list':
      return token.items;
    case 'table':
      return [...token.header, ...token.rows.flat()].flatMap(({ tokens }) => tokens as MarkedToken[]);
    default:
      return 'tokens' in token ? ((token.tokens ?? []) as MarkedToken[]) : [];
  }
}

// The ones people type. Others stay as they are, which still reads well enough.
const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  times: '×',
  divide: '÷',
  deg: '°',
  plusmn: '±',
  middot: '·',
  bull: '•',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  sect: '§',
  para: '¶',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
  le: '≤',
  ge: '≥',
  ne: '≠',
  asymp: '≈',
  infin: '∞',
  check: '✓',
};

const ENTITY = /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-zA-Z]+));/g;

/**
 * marked leaves `&lt;` and its kind as they are, for an HTML page to turn into `<`. Nothing here is HTML, so the
 * panel does that itself, and the result is still shown only as text.
 */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY, (entity, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED[name] ?? entity;
    const code = decimal === undefined ? Number.parseInt(hex ?? '', 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : entity;
  });
}

const BLOCKS = new Set<MarkedToken['type']>(['paragraph', 'heading', 'list', 'list_item', 'blockquote', 'table', 'code', 'hr', 'space']);

/** A reply as a screen reader should say it: the words, without the marks around them. */
export function plainText(text: string): string {
  const tokens = readMarkdown(text);
  if (!tokens) return text;
  // Line by line, because a pattern for space before a line break takes a time that grows with the square of a long run.
  return words(tokens)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n');
}

function words(tokens: readonly MarkedToken[]): string {
  return tokens.map((token) => wordsOf(token) + (BLOCKS.has(token.type) ? '\n' : '')).join('');
}

function wordsOf(token: MarkedToken): string {
  switch (token.type) {
    case 'text':
      return token.tokens ? words(inside(token)) : decodeEntities(token.text);
    case 'escape':
      return decodeEntities(token.text);
    case 'codespan':
    case 'code':
    case 'html':
      return token.text;
    case 'image':
      return `Image: ${decodeEntities(token.text)}`;
    case 'br':
      return '\n';
    case 'table':
      return [token.header, ...token.rows].map((row) => row.map(({ tokens }) => words(tokens as MarkedToken[])).join(', ')).join('\n');
    case 'checkbox':
    case 'hr':
    case 'space':
    case 'def':
      return '';
    default:
      return words(inside(token));
  }
}
