import { ToolResultSchema } from '@sidepiper/protocol';
import { HttpError } from '../http/httpError';
import { parseBody } from '../http/parseBody';
import { requireProject } from '../http/requireProject';
import type { Route } from '../http/route';
import { sendJson } from '../http/sendJson';
import type { Sessions } from '../sessions/sessions';

/**
 * What came of one of Claude's calls. It counts only for a call that still waits, in a conversation
 * of the project named. Anything else changes nothing: a result that came late, a second one, or one for another project.
 */
export function toolResultsRoute(sessions: Sessions): Route {
  return {
    method: 'POST',
    path: '/v1/tool-results',
    handle({ url, body, response }) {
      const project = requireProject(url);
      const { sessionId, callId, ...outcome } = parseBody(ToolResultSchema, body);
      const session = sessions.find(project, sessionId);
      if (!session?.answerCall(callId, outcome)) {
        throw new HttpError(404, "Claude isn't waiting for this any more, so nothing was changed. Claude may have been stopped.");
      }
      sendJson(response, 200, {});
    },
  };
}
