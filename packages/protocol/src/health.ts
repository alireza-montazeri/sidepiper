import * as z from 'zod';
import { shortList, shortText, TimeSchema } from './session';
import { MAX_SKILLS, SkillNameSchema } from './skills';

/** How Claude charges for conversations. "other" covers every sign-in SidePiper can't name for certain. */
export const BillingSchema = z.enum(['subscription', 'apiKey', 'other']);

const ClaudeVersionSchema = z.string().nullable();

/**
 * Between which moments, in milliseconds since 1970, a sign-in to a Claude plan ends by itself. Left out when Claude
 * doesn't say, or says it in a way that can't be read. An older server never sends it.
 */
export const SignInEndsSchema = z.object({ earliest: TimeSchema, latest: TimeSchema });

/** One state at a time, so an answer can't say both "not installed" and "signed in". */
export const ClaudeStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('notInstalled') }),
  z.object({ state: z.literal('signedOut'), version: ClaudeVersionSchema }),
  z.object({
    state: z.literal('signedIn'),
    version: ClaudeVersionSchema,
    billing: BillingSchema,
    signInEnds: SignInEndsSchema.optional().catch(undefined),
  }),
  // The check itself failed. That is not the same as being signed out.
  z.object({ state: z.literal('unknown'), version: ClaudeVersionSchema }),
]);

/** A skill of Claude Code on the server: what the user types after "/", what it is for, and what can follow its name. */
export const SkillSchema = z.object({ name: SkillNameSchema, description: shortText(300), hint: shortText(200) });

export const HealthSchema = z.object({
  // Tells a SidePiper server apart from anything else that happens to answer with JSON.
  name: z.literal('sidepiper'),
  version: z.string(),
  // Not limited to the current number: the extension has to read it to notice that they differ.
  protocol: z.int(),
  // Plain text, so a server with a newer model still works with an older extension. An honest server offers three, each
  // with a short name, so more are cut rather than drawn.
  models: shortList(shortText(200), 100),
  /** To choose from below those. A server that lists any takes every model's full name too. Missing from a server from before Task 20. */
  otherModels: shortList(shortText(200), 100).optional(),
  /** How hard Claude can think, the first being the default. Missing from a server from before Task 20, which refuses any. */
  efforts: shortList(shortText(100), 100).optional(),
  /** Whether a message can turn on Auto mode (D-127). Missing from a server from before Task 22, which refuses it. */
  autoMode: z.boolean().optional(),
  /**
   * What a message in Code can start with "/" (D-128). Missing from a server from before Task 23, which refuses any, and
   * while the server doesn't know. A list that can't be read is as good as none: everything else still works.
   */
  skills: shortList(SkillSchema, MAX_SKILLS).optional().catch(undefined),
  claude: ClaudeStatusSchema,
});

export type Billing = z.infer<typeof BillingSchema>;
export type ClaudeStatus = z.infer<typeof ClaudeStatusSchema>;
export type SignInEnds = z.infer<typeof SignInEndsSchema>;
export type Skill = z.infer<typeof SkillSchema>;
export type Health = z.infer<typeof HealthSchema>;
