import * as z from 'zod';

/** The answer to every request that fails. The message is written for the user and says what to do next. */
export const ErrorAnswerSchema = z.object({ error: z.string() });

export type ErrorAnswer = z.infer<typeof ErrorAnswerSchema>;
