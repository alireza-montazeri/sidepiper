import { PROTOCOL_VERSION, type Health } from '@sidepiper/protocol';
import type { ClaudeStatusCheck } from '../claude/claudeStatus';
import { EFFORTS, MODELS, OTHER_MODELS } from '../claude/models';
import { SMALL_BODY_BYTES, type Route } from '../http/route';
import { sendJson } from '../http/sendJson';
import { VERSION } from '../version';

export function healthRoute(claudeStatus: ClaudeStatusCheck): Route {
  return {
    method: 'GET',
    path: '/v1/health',
    maxBytes: SMALL_BODY_BYTES,
    async handle({ response }) {
      sendJson(response, 200, {
        name: 'sidepiper',
        version: VERSION,
        protocol: PROTOCOL_VERSION,
        models: [...MODELS],
        otherModels: [...OTHER_MODELS],
        efforts: [...EFFORTS],
        autoMode: true,
        claude: await claudeStatus.current(),
      } satisfies Health);
    },
  };
}
