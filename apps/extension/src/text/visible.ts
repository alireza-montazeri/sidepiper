/**
 * Characters that don't show, or that turn the text around them, so that one name can look like another. The two that
 * join letters or keep them apart stay out of it, because Persian, Hindi and emojis need them. The panel uses this too,
 * so nothing from Node.js or VS Code belongs here.
 */
const MISLEADING = /[\p{Cc}\p{Cs}\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;

/** The same text with a code in place of each such character, such as "\u{202e}". */
export function visible(text: string): string {
  return text.replace(MISLEADING, (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`);
}
