/** SidePiper's words for a problem say what happened in the first sentence, then what to do. */
export function splitFirstSentence(text: string): { readonly first: string; readonly rest: string } {
  const end = /[.!?]\s+/.exec(text);
  if (!end) return { first: text, rest: '' };
  return { first: text.slice(0, end.index + 1), rest: text.slice(end.index + end[0].length) };
}
