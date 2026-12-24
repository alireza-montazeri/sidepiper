import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ProjectEnvironment, ProjectId, ServerEvent, SessionMode, SessionSummary, ToolCallEvent } from '@sidepiper/protocol';
import type { ClaudeProgram } from '../claude/claudeProgram';
import type { Choice } from '../claude/models';
import { IdleClaudes } from './idleClaudes';
import { PictureSpace } from './pictureSpace';
import { Session } from './session';
import { loadSessions, type SavedSession } from './sessionFile';

export interface SessionsOptions {
  readonly program: ClaudeProgram;
  readonly dataDir: string;
  readonly publish: (project: ProjectId, event: ServerEvent) => void;
  /** Where Claude reaches the tool server, such as "http://127.0.0.1:8765". Known once the server listens. */
  readonly toolAddress: () => string;
  /** How many Claudes may wait with nothing to do. */
  readonly idleClaudes: number;
  /** Calls of tools in one request. */
  readonly maxSteps: number;
}

/** Every conversation on this server, the ones from before it started included. */
export class Sessions {
  readonly #options: SessionsOptions;
  readonly #folder: string;
  readonly #sessions = new Map<string, Session>();
  readonly #idleClaudes: IdleClaudes;
  /** What pictures take on the disk, Claude's copies included. */
  readonly pictures: PictureSpace;

  constructor(options: SessionsOptions) {
    this.#options = options;
    this.#idleClaudes = new IdleClaudes(options.idleClaudes);
    this.#folder = join(options.dataDir, 'sessions');
    const saved = loadSessions(this.#folder);
    this.pictures = new PictureSpace(this.#folder);
    for (const session of saved) this.#add(session);
  }

  list(project: ProjectId): SessionSummary[] {
    return [...this.#sessions.values()].filter((session) => session.project === project).map(({ record }) => record.summary);
  }

  /** Every call that waits for this project's computer, as the event that first asked for it. */
  /** In the order Claude made them, whichever conversation they belong to. */
  waitingCalls(project: ProjectId): ToolCallEvent[] {
    return [...this.#sessions.values()]
      .filter((session) => session.project === project)
      .flatMap((session) => session.waitingCalls)
      .sort((first, second) => first.made - second.made)
      .map(({ event }) => event);
  }

  /** In this project, or on the whole server. */
  count(project?: ProjectId): number {
    if (project === undefined) return this.#sessions.size;
    return [...this.#sessions.values()].filter((session) => session.project === project).length;
  }

  /** Of all conversations together. */
  get storedBytes(): number {
    let bytes = 0;
    for (const { record } of this.#sessions.values()) bytes += record.storedBytes;
    return bytes;
  }

  get workingCount(): number {
    return [...this.#sessions.values()].filter((session) => session.isWorking).length;
  }

  /** Code mode needs to know about the user's computer. */
  start(project: ProjectId, mode: SessionMode, choice: Choice, env?: ProjectEnvironment): Session {
    const id = randomUUID();
    const now = Date.now();
    const summary: SessionSummary = { id, title: '', mode, ...choice, status: 'idle', lastRequest: 'none', created: now, updated: now };
    const session = this.#add({ project, session: summary, history: [], partial: '', rev: 0, knownToClaude: 'no', lostText: '', ...(env && { env }) });
    session.record.announce();
    return session;
  }

  find(project: ProjectId, id: string): Session | undefined {
    const session = this.#sessions.get(id);
    return session?.project === project ? session : undefined;
  }

  /** Only for Claude's tool server, where the conversation's own token decides, not a project. */
  findAnywhere(id: string): Session | undefined {
    return this.#sessions.get(id);
  }

  /** Everyone is told at once. Settles when Claude and the files are gone too. */
  async delete(session: Session): Promise<void> {
    const { cleanUp } = session.delete();
    this.#sessions.delete(session.record.summary.id);
    await cleanUp();
  }

  async close(): Promise<void> {
    await Promise.all([...this.#sessions.values()].map((session) => session.close()));
  }

  #add(saved: SavedSession): Session {
    const { program, publish, toolAddress } = this.#options;
    const { id } = saved.session;
    const session = new Session({
      saved,
      program,
      toolAddress,
      idleClaudes: this.#idleClaudes,
      pictures: this.pictures,
      maxSteps: this.#options.maxSteps,
      folder: join(this.#folder, id),
      publish: (event) => {
        publish(saved.project, event);
      },
    });
    this.#sessions.set(id, session);
    return session;
  }
}
