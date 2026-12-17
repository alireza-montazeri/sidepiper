import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ProjectId, ServerEvent, SessionMode } from '@sidepiper/protocol';
import type { ClaudeProgram } from '../claude/claudeProgram';
import { Session } from './session';
import { SessionRecord } from './sessionRecord';

export interface SessionsOptions {
  readonly program: ClaudeProgram;
  readonly dataDir: string;
  readonly publish: (project: ProjectId, event: ServerEvent) => void;
}

/** Every conversation on this server. */
export class Sessions {
  readonly #options: SessionsOptions;
  readonly #sessions = new Map<string, Session>();

  constructor(options: SessionsOptions) {
    this.#options = options;
  }

  start(project: ProjectId, mode: SessionMode, model: string): Session {
    const { program, dataDir, publish } = this.#options;
    const id = randomUUID();
    const record = new SessionRecord({ id, mode, model }, (event) => {
      publish(project, event);
    });
    const session = new Session({ project, record, program, folder: join(dataDir, 'sessions', id) });
    this.#sessions.set(id, session);
    return session;
  }

  find(id: string): Session | undefined {
    return this.#sessions.get(id);
  }

  async close(): Promise<void> {
    await Promise.all([...this.#sessions.values()].map((session) => session.close()));
  }
}
