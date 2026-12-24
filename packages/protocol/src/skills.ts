import * as z from 'zod';

/** What a skill can be called. Without spaces, commas and brackets, which mean something where Claude Code reads names. */
export const SkillNameSchema = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}._:-]{0,99}$/u);

/** The first word of a message that starts with "/", without it. Undefined for any other message. */
export function commandIn(text: string): string | undefined {
  return /^\/(\S+)/.exec(text)?.[1];
}

/** The most skills that a server offers. */
export const MAX_SKILLS = 100;
