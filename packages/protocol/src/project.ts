import * as z from 'zod';

/** Identifies one VS Code workspace on one computer, so a tool call can never reach a different window. */
export const ProjectIdSchema = z.string().regex(/^[\w-]{8,80}$/);

export type ProjectId = z.infer<typeof ProjectIdSchema>;
