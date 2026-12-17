import type { EventStreams } from '../events/eventStreams';
import { requireProject } from '../http/requireProject';
import type { Route } from '../http/route';

export function eventsRoute(events: EventStreams): Route {
  return {
    method: 'GET',
    path: '/v1/events',
    handle({ url, response }) {
      events.open(requireProject(url), response, { type: 'hello', sessions: [], unansweredCallIds: [] });
    },
  };
}
