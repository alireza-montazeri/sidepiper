import { ClaudeStatusSchema, HealthSchema, PROTOCOL_VERSION, type ClaudeStatus, type Health } from '@sidepiper/protocol';
import * as z from 'zod';
import { readJson, requireAccepted } from './answers';
import { ask } from './ask';
import type { Login } from './login';
import { extensionOutdated, notSidePiper, ProblemError, serverFault, serverOutdated } from './problems';

/** The part that stays the same in every version, so that a different version can be recognised. */
const IdentitySchema = HealthSchema.pick({ name: true, protocol: true });

const ClaudeOnlySchema = z.object({ claude: ClaudeStatusSchema });

/** Makes sure that this is a SidePiper server, that it accepts the key, and that both sides speak the same version. */
export async function checkHealth(login: Login, signal: AbortSignal): Promise<Health> {
  const answer = await ask(login, '/v1/health', signal);
  await requireAccepted(answer, login.server);
  const health = await readJson(answer);

  const identity = IdentitySchema.safeParse(health);
  if (!identity.success) throw new ProblemError(notSidePiper(login.server));
  if (identity.data.protocol < PROTOCOL_VERSION) throw new ProblemError(serverOutdated());
  if (identity.data.protocol > PROTOCOL_VERSION) throw new ProblemError(extensionOutdated());
  const checked = HealthSchema.safeParse(health);
  if (!checked.success) throw new ProblemError(serverFault(login.server));
  return checked.data;
}

/** Asks the server again about Claude only. Throws if the answer can't be read, or doesn't come. */
export async function checkClaude(login: Login, signal: AbortSignal): Promise<ClaudeStatus> {
  const answer = await ask(login, '/v1/health', signal);
  await requireAccepted(answer, login.server);
  return ClaudeOnlySchema.parse(await readJson(answer)).claude;
}
