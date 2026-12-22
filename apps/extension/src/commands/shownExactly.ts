/** Every kind of line break. A shell runs each line, while the card would show one under the other, or only the last. */
const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/u;

/**
 * Characters that can't be seen, or that change how the text around them is shown: control and format characters,
 * spaces other than the plain one, characters that have no meaning yet or are for private use, half of a character pair,
 * and characters that show as nothing. Some of those are marks, such as variation selectors, so the check for marks
 * alone would let them through after a letter. Unicode doesn't count the Braille blank among them, so it is named.
 */
const HIDDEN = /(?! )[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** A mark such as an accent that sits on nothing, or one of several piled up, can cover the characters next to it. */
const MISPLACED_MARK = /(?<![\p{L}\p{N}])\p{M}|\p{M}{3}/u;

/**
 * Why a command can't be shown on the card exactly as it would run, for Claude. Null if it can. Each refusal says how
 * to write it instead, because then the card always shows everything that runs (D-82).
 */
export function whyNotShown(command: string): string | null {
  if (LINE_BREAK.test(command)) {
    return "SidePiper didn't run this, because it has more than one line, and the user must see exactly what runs. Write it on one line: join the steps with &&, or write them into a script file and run that.";
  }
  const hidden = HIDDEN.exec(command) ?? MISPLACED_MARK.exec(command);
  if (hidden) {
    const code = (hidden[0].codePointAt(0) ?? 0).toString(16);
    return `SidePiper didn't run this, because it holds a character that can't be seen, or that changes how the text around it looks (\\u{${code}} at position ${String(hidden.index + 1)}), and the user must see exactly what runs. Write it without that character, joining steps with && where needed, or put them in a script file and run that.`;
  }
  return null;
}
