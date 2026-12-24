import { PROTOCOL_VERSION, type Health } from '@sidepiper/protocol';
import type { ClaudeStatusCheck } from '../claude/claudeStatus';
import { EFFORTS, MODELS, OTHER_MODELS } from '../claude/models';
import type { SkillList } from '../claude/skillList';
import { SMALL_BODY_BYTES, type Route } from '../http/route';
import { sendJson } from '../http/sendJson';
import { VERSION } from '../version';

export function healthRoute(claudeStatus: ClaudeStatusCheck, skillList: SkillList): Route {
  return {
    method: 'GET',
    path: '/v1/health',
    maxBytes: SMALL_BODY_BYTES,
    async handle({ response }) {
      const [claude, skills] = await Promise.all([claudeStatus.current(), skillList.current()]);
      sendJson(response, 200, {
        name: 'sidepiper',
        version: VERSION,
        protocol: PROTOCOL_VERSION,
        models: [...MODELS],
        otherModels: [...OTHER_MODELS],
        efforts: [...EFFORTS],
        autoMode: true,
        ...(skills && { skills: skills.offered.map(({ name, description, hint }) => ({ name, description, hint })) }),
        claude,
      } satisfies Health);
    },
  };
}
