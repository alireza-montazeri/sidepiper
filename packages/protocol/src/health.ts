import * as z from 'zod';

/** How Claude charges for conversations. "other" covers every sign-in SidePiper can't name for certain. */
export const BillingSchema = z.enum(['subscription', 'apiKey', 'other']);

const ClaudeVersionSchema = z.string().nullable();

/** One state at a time, so an answer can't say both "not installed" and "signed in". */
export const ClaudeStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('notInstalled') }),
  z.object({ state: z.literal('signedOut'), version: ClaudeVersionSchema }),
  z.object({ state: z.literal('signedIn'), version: ClaudeVersionSchema, billing: BillingSchema }),
  // The check itself failed. That is not the same as being signed out.
  z.object({ state: z.literal('unknown'), version: ClaudeVersionSchema }),
]);

export const HealthSchema = z.object({
  // Tells a SidePiper server apart from anything else that happens to answer with JSON.
  name: z.literal('sidepiper'),
  version: z.string(),
  // Not limited to the current number: the extension has to read it to notice that they differ.
  protocol: z.int(),
  // Plain text, so a server with a newer model still works with an older extension.
  models: z.array(z.string()),
  claude: ClaudeStatusSchema,
});

export type Billing = z.infer<typeof BillingSchema>;
export type ClaudeStatus = z.infer<typeof ClaudeStatusSchema>;
export type Health = z.infer<typeof HealthSchema>;
