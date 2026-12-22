/**
 * Characters that don't show, show as nothing or as a blank, or turn the text around them, so that one name can look
 * like another: control characters, half of a character pair, line and paragraph separators, the Braille blank, and
 * every character that Unicode says shows as nothing, such as U+034F or a variation selector after a letter. Left out
 * are the ones that emojis and some scripts need: the two that join letters or keep them apart, which Persian, Hindi and
 * emojis use, the two selectors between text and emoji style, and the tags that spell a flag such as Scotland's. The
 * panel uses this too, so nothing from Node.js or VS Code belongs here. The ones left out are written one by one, because
 * in a class they would look as if they joined the characters next to them.
 */
const MISLEADING = /(?!\u200c|\u200d|\ufe0e|\ufe0f|[\u{e0020}-\u{e007f}])[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/gu;

/** The same text with a code in place of each such character, such as "\u{202e}". */
export function visible(text: string): string {
  return text.replace(MISLEADING, (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`);
}
