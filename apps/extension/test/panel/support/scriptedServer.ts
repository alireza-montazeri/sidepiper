import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ClaudeStatus, HistoryItem, ServerEvent, SessionHistory, SessionSummary, Skill, ToolCallEvent } from '@sidepiper/protocol';
import { until } from '../../../../../test/support/clock';
import { SOME_KEY } from '../../connection/support/connectTo';
import { HEALTHY, startOddServer } from '../../connection/support/oddServer';

/** A request that waits until the test answers it. */
export interface HeldRequest {
  readonly method: string;
  /** Without the query. */
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
  answer(status: number, body: unknown): void;
  /** Answers with no body, as Node.js itself does when a request takes too long to arrive. */
  answerEmpty(status: number): void;
  /** Ends the connection without an answer, as a network that fails does. */
  drop(): void;
}

/**
 * Plays a SidePiper server whose every answer the test decides. Health and the event stream answer by themselves; every
 * other request waits until the test takes it with `next` and answers it.
 */
export interface ScriptedServer {
  readonly url: string;
  readonly key: string;
  /** Listed in "hello". */
  readonly conversations: Map<string, ScriptedConversation>;
  /** Adds a conversation that already exists on the server. One with a history has finished its last request. */
  conversation(history?: readonly HistoryItem[], details?: Partial<SessionSummary>): ScriptedConversation;
  /** The calls that Claude waits for. "hello" lists them, and each is sent again after it, as the real server does. */
  waitingCalls: readonly ToolCallEvent[];
  /** Sends an event on every open event stream. */
  push(event: ServerEvent): void;
  /** Sends this text on every open event stream as it is, so that a test can send what no honest server would. */
  pushRaw(text: string): void;
  /** Ends every event stream, as a server that restarts does. */
  dropStreams(): void;
  /** What the server sends on every event stream while nothing happens, so that the extension knows it is still there. */
  keepAlive(): void;
  /** How many event streams are open now. */
  readonly streams: number;
  /** Waits for the next request that nobody has taken yet, with this method and a path that starts like this. */
  next(method: string, pathStart?: string): Promise<HeldRequest>;
  /** Takes the next load of this conversation and answers it with what the conversation holds now. */
  answerLoad(conversation: ScriptedConversation): Promise<void>;
  /** Every request but health and events so far, oldest first. */
  readonly asked: HeldRequest[];
  /** What health says of Claude from now on. */
  claude: unknown;
  /** Whether health offers Auto mode from now on. Undefined is a server from before Task 22. */
  autoMode: boolean | undefined;
  /** The skills that health offers from now on. Undefined is a server from before Task 23. */
  skills: readonly Skill[] | undefined;
  /** How many times health was asked so far. */
  readonly healthChecks: number;
  /** Every access key that came with a request so far, each once. */
  readonly keysHeard: ReadonlySet<string>;
}

/** What health offers to choose from, only models if the server is one from before Task 20, the version the server gives for itself, and its access key. It takes any key. */
export async function startScriptedServer({
  models = HEALTHY.models,
  otherModels,
  efforts,
  autoMode,
  skills,
  version = HEALTHY.version,
  key = SOME_KEY,
}: {
  readonly models?: readonly string[];
  readonly otherModels?: readonly string[];
  readonly efforts?: readonly string[];
  /** Missing, as from a server from before Task 22. */
  readonly autoMode?: boolean;
  /** Missing, as from a server from before Task 23. */
  readonly skills?: readonly Skill[];
  readonly version?: string;
  readonly key?: string;
} = {}): Promise<ScriptedServer> {
  const streams = new Set<ServerResponse>();
  const waiting: HeldRequest[] = [];
  const asked: HeldRequest[] = [];
  let healthChecks = 0;
  const conversations = new Map<string, ScriptedConversation>();

  const hello = (): ServerEvent => ({
    type: 'hello',
    sessions: [...conversations.values()].map(({ summary }) => summary),
    unansweredCallIds: server.waitingCalls.map(({ callId }) => callId),
  });
  const write = (response: ServerResponse, event: ServerEvent) => response.write(`data: ${JSON.stringify(event)}\n\n`);

  const { url, requests } = await startOddServer((request, response) => {
    const address = new URL(request.url ?? '/', 'http://server');
    if (address.pathname === '/v1/health') {
      healthChecks += 1;
      response.writeHead(200).end(JSON.stringify({ ...HEALTHY, version, models, otherModels, efforts, autoMode: server.autoMode, skills: server.skills, claude: server.claude }));
    } else if (address.pathname === '/v1/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      streams.add(response);
      response.on('close', () => streams.delete(response));
      for (const event of [hello(), ...server.waitingCalls]) write(response, event);
    } else {
      void hold(request, response, address).then((held) => {
        asked.push(held);
        waiting.push(held);
      });
    }
  });

  const server: ScriptedServer = {
    url,
    key,
    get keysHeard() {
      return new Set(requests.flatMap(({ headers }) => (headers.authorization === undefined ? [] : [headers.authorization.replace(/^Bearer /, '')])));
    },
    claude: HEALTHY.claude satisfies ClaudeStatus,
    autoMode,
    skills,
    get healthChecks() {
      return healthChecks;
    },
    conversations,
    conversation(history = [], details = {}) {
      const conversation = new ScriptedConversation(server, history, details);
      conversations.set(conversation.id, conversation);
      return conversation;
    },
    waitingCalls: [],
    push(event) {
      for (const stream of streams) write(stream, event);
    },
    pushRaw(text) {
      for (const stream of streams) stream.write(text);
    },
    dropStreams() {
      for (const stream of streams) stream.destroy();
    },
    keepAlive() {
      for (const stream of streams) stream.write(': keep-alive\n\n');
    },
    get streams() {
      return streams.size;
    },
    async next(method, pathStart = '/') {
      const fits = (held: HeldRequest) => held.method === method && held.path.startsWith(pathStart);
      await until(() => waiting.some(fits));
      const index = waiting.findIndex(fits);
      const [held] = waiting.splice(index, 1);
      if (!held) throw new Error('Nothing was waiting.');
      return held;
    },
    async answerLoad(conversation) {
      (await server.next('GET', `/v1/sessions/${conversation.id}`)).answer(200, conversation.contents());
    },
    asked,
  };
  return server;
}

async function hold(request: IncomingMessage, response: ServerResponse, address: URL): Promise<HeldRequest> {
  let text = '';
  request.setEncoding('utf8');
  for await (const part of request as AsyncIterable<string>) text += part;
  return {
    method: request.method ?? '',
    path: address.pathname,
    query: address.searchParams,
    body: text === '' ? undefined : (JSON.parse(text) as unknown),
    answer(status, body) {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    },
    answerEmpty(status) {
      response.writeHead(status, { Connection: 'close' }).end();
    },
    drop() {
      response.destroy();
    },
  };
}

/** A conversation as the server keeps it. Each change goes out as an event with the next revision number. */
export class ScriptedConversation {
  readonly id: string;
  summary: SessionSummary;
  history: HistoryItem[];
  partial = '';
  rev = 1;
  readonly #server: ScriptedServer;
  #isSilent = false;

  constructor(server: ScriptedServer, history: readonly HistoryItem[], details: Partial<SessionSummary>) {
    this.#server = server;
    this.id = details.id ?? randomUUID();
    this.history = [...history];
    const title = history.find((item) => item.kind === 'user')?.text ?? '';
    const lastRequest = history.length > 0 ? 'completed' : 'none';
    this.summary = { id: this.id, title, mode: 'chat', model: 'haiku', status: 'idle', lastRequest, created: 1, updated: 1, ...details };
  }

  /** What a load answers right now. */
  contents(): SessionHistory {
    return { session: this.summary, history: [...this.history], partial: this.partial, rev: this.rev };
  }

  add(item: HistoryItem): void {
    if (item.kind === 'assistant') this.partial = '';
    this.history.push(item);
    this.#tell({ type: 'item', index: this.history.length - 1, item });
  }

  /** As when a step ends: the entry changes where it is. */
  replace(index: number, item: HistoryItem): void {
    this.history[index] = item;
    this.#tell({ type: 'item', index, item });
  }

  write(text: string, { startsOver = false } = {}): void {
    this.partial = startsOver ? text : this.partial + text;
    this.#stopRetrying();
    this.#tell({ type: 'delta', text, startsOver });
  }

  /** As the server does while Claude tries to reach Anthropic again, until text comes or the request ends. */
  retrying(attempt: number, of = 10): void {
    this.#change({ retry: { attempt, of } });
  }

  #stopRetrying(): void {
    if (!this.summary.retry) return;
    const summary = { ...this.summary };
    delete summary.retry;
    this.summary = summary;
    this.#change({});
  }

  /** As the server does when a message arrives. */
  begin(text: string): void {
    this.add({ kind: 'user', text });
    this.#change({ status: 'working', title: this.summary.title || text });
  }

  /** As the server does when a reply ends. A text that Claude didn't finish stays. */
  end(lastRequest: SessionSummary['lastRequest'] = 'completed', last?: HistoryItem): void {
    if (this.partial !== '') this.add({ kind: 'assistant', text: this.partial });
    if (last) this.add(last);
    // As the server does, only a request that failed says how, and the retries are over.
    const summary = { ...this.summary };
    delete summary.problem;
    delete summary.retry;
    this.summary = summary;
    this.#change({ status: 'idle', lastRequest, ...(lastRequest === 'failed' && last?.kind === 'error' && { problem: last.text }) });
  }

  /** Changes that nobody hears of, as when the connection loses an event. */
  miss(change: () => void): void {
    this.#isSilent = true;
    try {
      change();
    } finally {
      this.#isSilent = false;
    }
  }

  delete(): void {
    this.#server.conversations.delete(this.id);
    this.#tell({ type: 'session_deleted' });
  }

  #change(details: Partial<SessionSummary>): void {
    this.summary = { ...this.summary, updated: this.summary.updated + 1, ...details };
    this.#tell({ type: 'session', session: this.summary });
  }

  #tell(change: DistributiveOmit<ServerEvent & { sessionId: string }, 'sessionId' | 'rev'>): void {
    this.rev += 1;
    if (!this.#isSilent) this.#server.push({ ...change, sessionId: this.id, rev: this.rev } as ServerEvent);
  }
}

type DistributiveOmit<Type, Key extends PropertyKey> = Type extends unknown ? Omit<Type, Key> : never;
