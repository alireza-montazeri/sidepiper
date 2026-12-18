import type { EventStreams } from '../events/eventStreams';
import { requireProject } from '../http/requireProject';
import type { Route } from '../http/route';
import type { Sessions } from '../sessions/sessions';

export function eventsRoute(events: EventStreams, sessions: Sessions): Route {
  return {
    method: 'GET',
    path: '/v1/events',
    handle({ url, response }) {
      const project = requireProject(url);
      // Nothing may wait between making the list and opening the stream. A change in between would reach nobody.
      events.open(project, response, { type: 'hello', sessions: sessions.list(project), unansweredCallIds: [] });
    },
  };
}
