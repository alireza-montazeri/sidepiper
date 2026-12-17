import { requireProject } from '../http/requireProject';
import type { Route } from '../http/route';

export function eventsRoute(): Route {
  return {
    method: 'GET',
    path: '/v1/events',
    handle({ url, response }) {
      requireProject(url);
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.flushHeaders();
    },
  };
}
