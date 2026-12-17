import { PROTOCOL_VERSION, type Health } from '@sidepiper/protocol';
import type { Route } from '../http/route';
import { sendJson } from '../http/sendJson';
import { VERSION } from '../version';

export function healthRoute(): Route {
  return {
    method: 'GET',
    path: '/v1/health',
    handle({ response }) {
      sendJson(response, 200, {
        name: 'sidepiper',
        version: VERSION,
        protocol: PROTOCOL_VERSION,
        models: [],
        claude: { state: 'unknown', version: null },
      } satisfies Health);
    },
  };
}
