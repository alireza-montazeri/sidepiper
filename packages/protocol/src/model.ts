/** Longer than any name so far, and short enough to show. */
const MAX_MODEL_NAME = 100;

const FULL_NAME = /^claude(?:-[a-z0-9]+)+$/;

/**
 * Whether this is written as a model's full name, such as "claude-opus-5-5". It becomes an argument for Claude Code, so
 * nothing else passes. Not even the "[1m]" that Claude Code takes after some names, because it can cost extra.
 */
export function isFullModelName(text: string): boolean {
  return text.length <= MAX_MODEL_NAME && FULL_NAME.test(text);
}
