import {
  SessionAnswerSchema,
  SessionHistorySchema,
  type ServerEvent,
  type SessionHistory,
  type SessionSummary,
  type StepOutcome,
  type ToolCallEvent,
  type ToolCancelEvent,
} from '@sidepiper/protocol';
import { expect } from 'vitest';
import { until } from '../../../../test/support/clock';
import { openStream, type OpenStream } from './openStream';
import { bearer, send } from './send';
import type { Access } from './testServer';

type SessionEvent = Exclude<ServerEvent, { type: 'hello' | 'tool_call' | 'tool_cancel' }>;

/** Does what the extension does: it holds the event stream of one project open, and sends requests for it. */
export class Client {
  readonly #server: Access;
  readonly #project: string;
  readonly #stream: OpenStream;
  readonly #events: SessionEvent[] = [];
  readonly #toolEvents: (ToolCallEvent | ToolCancelEvent)[] = [];

  private constructor(
    server: Access,
    project: string,
    stream: OpenStream,
    readonly listed: readonly SessionSummary[],
    /** The calls that waited for this project when it connected. */
    readonly unansweredCallIds: readonly string[],
  ) {
    this.#server = server;
    this.#project = project;
    this.#stream = stream;
    void this.#listen();
  }

  static async connect(server: Access, project = 'project-one'): Promise<Client> {
    const stream = await openStream(server, project);
    const hello = await stream.next();
    if (typeof hello === 'string' || hello.type !== 'hello') throw new Error('The stream did not start with hello.');
    return new Client(server, project, stream, hello.sessions, hello.unansweredCallIds);
  }

  /** Every call Claude made that reached this project, oldest first, the ones sent again after a reconnect included. */
  get toolCalls(): ToolCallEvent[] {
    return this.#toolEvents.filter((event) => event.type === 'tool_call');
  }

  /** Every call the server said it no longer waits for, oldest first. */
  get toolCancels(): ToolCancelEvent[] {
    return this.#toolEvents.filter((event) => event.type === 'tool_cancel');
  }

  /** Waits until this many calls have reached this project, and returns them. */
  async calls(count: number): Promise<ToolCallEvent[]> {
    await until(() => this.toolCalls.length >= count);
    return this.toolCalls;
  }

  /** Sends what the user's computer found, as the extension does. Returns the status of the answer. */
  async answerCall({ sessionId, callId }: ToolCallEvent, text: string, isError = false, outcome?: StepOutcome): Promise<number | undefined> {
    return (await this.ask('POST', '/v1/tool-results', { sessionId, callId, text, isError, outcome })).status;
  }

  /** Every event about this conversation so far, oldest first. */
  heard(id: string): SessionEvent[] {
    return this.#events.filter(({ sessionId }) => sessionId === id);
  }

  /** Waits until Claude has written this much of the entry it is working on. */
  async written(id: string, text: string): Promise<void> {
    await until(() => this.#unfinished(id) === text);
  }

  /** Waits until this many requests in the conversation have ended. */
  async ended(id: string, count = 1): Promise<void> {
    const isEnd = (event: SessionEvent) => event.type === 'session' && event.session.status === 'idle' && event.session.lastRequest !== 'none';
    await until(() => this.heard(id).filter(isEnd).length >= count);
  }

  async start(body: object = {}): Promise<string> {
    const answer = await this.ask('POST', '/v1/sessions', { project: this.#project, mode: 'chat', ...body });
    expect(answer).toMatchObject({ status: 200 });
    return SessionAnswerSchema.parse(answer.body).session.id;
  }

  async say(id: string, text: string, choice: { readonly model?: string; readonly effort?: string; readonly autoMode?: boolean; readonly skill?: string } = {}): Promise<void> {
    expect(await this.ask('POST', `/v1/sessions/${id}/messages`, { text, ...choice })).toMatchObject({ status: 200 });
  }

  /** Returns once the reply has stopped. */
  async stop(id: string): Promise<void> {
    const answer = await this.ask('POST', `/v1/sessions/${id}/stop`);
    expect(answer.status).toBe(200);
    expect(SessionAnswerSchema.parse(answer.body).session).toMatchObject({ status: 'idle', lastRequest: 'stopped' });
  }

  async load(id: string): Promise<SessionHistory> {
    const answer = await this.ask('GET', `/v1/sessions/${id}`);
    expect(answer.status).toBe(200);
    return SessionHistorySchema.parse(answer.body);
  }

  async ask(method: string, path: string, body?: object): Promise<{ status: number | undefined; body: unknown }> {
    const answer = await send(this.#server.url, `${path}?project=${this.#project}`, {
      method,
      headers: bearer(this.#server.key),
      ...(body && { body: Buffer.from(JSON.stringify(body)) }),
    });
    return { status: answer.status, body: JSON.parse(answer.body) };
  }

  #unfinished(id: string): string {
    let text = '';
    for (const event of this.heard(id)) {
      if (event.type === 'delta') text = event.startsOver ? event.text : text + event.text;
      if (event.type === 'item') text = '';
    }
    return text;
  }

  async #listen(): Promise<void> {
    try {
      for (;;) {
        const event = await this.#stream.next();
        if (typeof event === 'string') continue;
        if (event.type === 'tool_call' || event.type === 'tool_cancel') this.#toolEvents.push(event);
        else if (event.type !== 'hello') this.#events.push(event);
      }
    } catch {
      // The server stopped, or the test is over.
    }
  }
}
