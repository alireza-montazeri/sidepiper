import { SessionAnswerSchema, type ProjectId, type ServerEvent } from '@sidepiper/protocol';
import type { Request } from '../connection/connection';
import { ProblemError, type Problem } from '../connection/problems';
import type { OpenRequests } from '../workspace/openRequests';

export interface AgentsControlOptions {
  readonly project: ProjectId;
  /** Told when the user stops a task, because Claude may then use the project no more. */
  readonly openRequests: OpenRequests;
  /** Throws a ProblemError. */
  readonly request: <Answer>(request: Request<Answer>) => Promise<Answer>;
  /** Something that the panel shows is different now. */
  readonly onChange: () => void;
}

/** What the Agents tab does with tasks, whichever conversation the Code tab shows. Doesn't use VS Code. */
export class AgentsControl {
  readonly #options: AgentsControlOptions;
  /** Tasks the user has stopped, until the server says they are. */
  readonly #stopping = new Set<string>();
  #problem: Problem | null = null;

  constructor(options: AgentsControlOptions) {
    this.#options = options;
  }

  get stopping(): ReadonlySet<string> {
    return this.#stopping;
  }

  /** What went wrong last, with what to do about it. */
  get problem(): Problem | null {
    return this.#problem;
  }

  async stop(id: string): Promise<void> {
    if (this.#stopping.has(id)) return;
    const { project, openRequests, request, onChange } = this.#options;
    this.#stopping.add(id);
    this.#problem = null;
    // At once, and whatever becomes of the request: the user wants nothing more from Claude now.
    openRequests.end(id);
    onChange();
    try {
      await request({ method: 'POST', path: `/v1/sessions/${id}/stop?project=${project}`, answer: SessionAnswerSchema });
    } catch (error) {
      this.#stopping.delete(id);
      const why = error instanceof ProblemError ? `${error.problem.summary} ` : '';
      this.#problem = { summary: "SidePiper couldn't stop Claude.", nextStep: `${why}Press Stop again.`, field: null };
      onChange();
    }
  }

  onEvent(event: ServerEvent): void {
    switch (event.type) {
      case 'session':
        if (event.session.status === 'idle' && this.#stopping.delete(event.sessionId)) this.#options.onChange();
        break;
      case 'session_deleted':
        if (this.#stopping.delete(event.sessionId)) this.#options.onChange();
        break;
      case 'hello': {
        const working = new Set(event.sessions.filter(({ status }) => status === 'working').map(({ id }) => id));
        for (const id of this.#stopping) if (!working.has(id)) this.#stopping.delete(id);
        break;
      }
      default:
        break;
    }
  }
}
