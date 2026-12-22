import * as z from 'zod';
import { MAX_WORDS_LENGTH, shortText } from './session';

/** The answer to every request that fails. The message is written for the user and says what to do next. */
export const ErrorAnswerSchema = z.object({ error: shortText(MAX_WORDS_LENGTH) });

export type ErrorAnswer = z.infer<typeof ErrorAnswerSchema>;
