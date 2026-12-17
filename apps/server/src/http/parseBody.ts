import type * as z from 'zod';
import { parseJson } from '../parseJson';
import { HttpError } from './httpError';

/** Returns what a request says, or refuses it with a message for the user. */
export function parseBody<Contents>(schema: z.ZodType<Contents>, body: Buffer): Contents {
  const contents = schema.safeParse(parseJson(body.toString('utf8')));
  if (!contents.success) throw new HttpError(400, explain(contents.error.issues[0]));
  return contents.data;
}

function explain(issue: z.core.$ZodIssue | undefined): string {
  // Written for the user, next to the check in the schema.
  if (issue?.code === 'custom') return issue.message;
  const [part] = issue?.code === 'unrecognized_keys' ? issue.keys : (issue?.path ?? []);
  if (part === undefined) return 'This request arrived damaged. Try again.';
  return `The SidePiper server can't handle the "${String(part)}" of this request. It may be older than the extension. Ask whoever set it up to update it, then try again.`;
}
