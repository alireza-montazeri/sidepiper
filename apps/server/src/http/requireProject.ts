import { ProjectIdSchema, type ProjectId } from '@sidepiper/protocol';
import { HttpError } from './httpError';

/** The project named in the address. A request without one could end up in somebody else's window. */
export function requireProject(url: URL): ProjectId {
  const project = ProjectIdSchema.safeParse(url.searchParams.get('project'));
  if (!project.success) {
    throw new HttpError(
      400,
      'This request needs a "project" in its address: 8 to 80 letters, digits, "-" or "_". If SidePiper sent it, update SidePiper and try again.',
    );
  }
  return project.data;
}
