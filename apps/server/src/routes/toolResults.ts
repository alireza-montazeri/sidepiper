import { MAX_TOOL_RESULT_LENGTH, ToolResultSchema } from '@sidepiper/protocol';
import { HttpError } from '../http/httpError';
import { parseBody } from '../http/parseBody';
import { requireProject } from '../http/requireProject';
import type { Route } from '../http/route';
import { sendJson } from '../http/sendJson';
import type { Sessions } from '../sessions/sessions';

/** JSON may write a character of the text as six bytes, and the other fields are short. In whole KB, as a refusal says it. */
const MAX_RESULT_BYTES = Math.ceil((6 * MAX_TOOL_RESULT_LENGTH) / 1024 + 16) * 1024;

/**
 * What came of one of Claude's calls. It counts only for a call that still waits, in a conversation
 * of the project named. Anything else changes nothing: a result that came late, a second one, or one for another project.
 */
export function toolResultsRoute(sessions: Sessions): Route {
  return {
    method: 'POST',
    path: '/v1/tool-results',
    maxBytes: MAX_RESULT_BYTES,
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
