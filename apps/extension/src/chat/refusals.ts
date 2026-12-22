import { MAX_ATTACHMENTS } from '@sidepiper/protocol';
import type { Problem } from '../panel/messages';

/**
 * Why a file wasn't attached, and what to do. The panel refuses most files itself, and the extension the few it finds
 * later, so both word them here.
 */
export function refusal(summary: string, nextStep: string): Problem {
  return { summary, nextStep, field: null, actor: 'user', kind: 'attachRefused' };
}

/** The files past the limit for one message, by name. */
export function tooManyFiles(names: readonly string[]): Problem {
  const quoted = listed(names.map((name) => `"${name}"`));
  return refusal(
    `You can attach up to ${MAX_ATTACHMENTS} files to one message, so ${quoted} ${names.length === 1 ? "wasn't" : "weren't"} attached.`,
    names.length === 1 ? 'Send it in another message.' : 'Send them in another message.',
  );
}

/** "a, b and c". */
export function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}
