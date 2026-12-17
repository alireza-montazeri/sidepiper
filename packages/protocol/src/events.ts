import * as z from 'zod';

/** One conversation in a list. */
export const SessionSummarySchema = z.object({ id: z.uuid() });

/** Sent first on every connection, so the extension can catch up on whatever it missed. */
export const HelloEventSchema = z.object({
  type: z.literal('hello'),
  sessions: z.array(SessionSummarySchema),
  unansweredCallIds: z.array(z.uuid()),
});

/** Everything the server can send on the event stream. */
export const ServerEventSchema = z.discriminatedUnion('type', [HelloEventSchema]);

export type ServerEvent = z.infer<typeof ServerEventSchema>;
