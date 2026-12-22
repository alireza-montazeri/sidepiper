/**
 * Characters that don't show, show as nothing or as a blank, or turn the text around them, so that one name can look
 * like another: control characters, half of a character pair, line and paragraph separators, the Braille blank, and
 * every character that Unicode says shows as nothing, such as U+034F or a variation selector after a letter. Left out
 * are the ones that emojis and some scripts need: the two that join letters or keep them apart, which Persian, Hindi and
 * emojis use, and the two selectors between text and emoji style. The panel uses this too, so nothing from Node.js or
 * VS Code belongs here. The ones left out are written one by one, because in a class they would look as if they joined
 * the characters next to them.
 */
const MISLEADING = /(?!\u200c|\u200d|\ufe0e|\ufe0f)[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u;

/**
 * The flags of England, Scotland and Wales, the only emojis with tags: a black flag, then "gbeng", "gbsct" or "gbwls" in
 * tags that don't show. Tags anywhere else could spell a message that only a program sees.
 */
const TAGGED_FLAG = /\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}/u;

const FLAG_OR_MISLEADING = new RegExp(`(${TAGGED_FLAG.source})|${MISLEADING.source}`, 'gu');

/** The same text with a code in place of each such character, such as "\u{202e}". */
export function visible(text: string): string {
  return text.replace(FLAG_OR_MISLEADING, (found, flag?: string) => flag ?? `\\u{${(found.codePointAt(0) ?? 0).toString(16)}}`);
}
