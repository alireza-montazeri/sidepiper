import { Lexer, type MarkedToken, type Token } from 'marked';

/** More than this many quote or list marks at the start of one line crash the reader (3,000 `>` do). */
const MAX_MARKS_ON_A_LINE = 32;
/** Deeper than this, drawing takes long and nobody can read it anyway. A list in a list adds about two. */
const MAX_DEPTH = 64;

const MARK = /[ \t]*(?:>|[-*+](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$))[ \t]?/y;

/**
 * Claude's Markdown, as marked reads it. Null means: show it as plain text, because it is nested too deeply or the
 * reader failed. Only the reader is used. Drawing is the panel's own, so nothing here ever becomes HTML.
 */
export function readMarkdown(text: string): readonly MarkedToken[] | null {
  if (hasTooManyMarks(text)) return null;
  let tokens: Token[];
  try {
    // A single new line starts a new line, as in a GitHub comment. Claude writes lists of lines that way.
    tokens = Lexer.lex(text, { gfm: true, breaks: true });
  } catch {
    return null;
  }
  // No extensions are used, so every token is one of marked's own kinds. The same holds for the casts below.
  const known = tokens as MarkedToken[];
  return depthOf(known) > MAX_DEPTH ? null : known;
}

function hasTooManyMarks(text: string): boolean {
  for (let start = 0; start < text.length; ) {
    MARK.lastIndex = start;
    let marks = 0;
    while (MARK.test(text)) {
      marks += 1;
      if (marks > MAX_MARKS_ON_A_LINE) return true;
    }
    const end = text.indexOf('\n', start);
    if (end === -1) break;
    start = end + 1;
  }
  return false;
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
  return words(tokens)
    .replace(/[ \t]*\n\s*/g, '\n')
    .trim();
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
