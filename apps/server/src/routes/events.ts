import type { EventStreams } from '../events/eventStreams';
import { waitWithoutLimit } from '../http/connections';
import { requireProject } from '../http/requireProject';
import { SMALL_BODY_BYTES, type Route } from '../http/route';
import type { Sessions } from '../sessions/sessions';

export function eventsRoute(events: EventStreams, sessions: Sessions): Route {
  return {
    method: 'GET',
    path: '/v1/events',
    maxBytes: SMALL_BODY_BYTES,
    handle({ url, request, response }) {
      const project = requireProject(url);
      waitWithoutLimit(request);
      // Nothing may wait between making the list and opening the stream. A change in between would reach nobody.
      // The calls that wait come again after hello, because the window that had them may be gone.
      const calls = sessions.waitingCalls(project);
      events.open(project, response, { type: 'hello', sessions: sessions.list(project), unansweredCallIds: calls.map(({ callId }) => callId) }, ...calls);
    },
  };
}
