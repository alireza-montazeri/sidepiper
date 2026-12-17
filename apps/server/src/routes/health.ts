import { PROTOCOL_VERSION, type Health } from '@sidepiper/protocol';
import type { ClaudeStatusCheck } from '../claude/claudeStatus';
import { MODELS } from '../claude/models';
import type { Route } from '../http/route';
import { sendJson } from '../http/sendJson';
import { VERSION } from '../version';

export function healthRoute(claudeStatus: ClaudeStatusCheck): Route {
  return {
    method: 'GET',
    path: '/v1/health',
    async handle({ response }) {
      sendJson(response, 200, {
        name: 'sidepiper',
        version: VERSION,
        protocol: PROTOCOL_VERSION,
        models: [...MODELS],
        claude: await claudeStatus.current(),
      } satisfies Health);
    },
  };
}
