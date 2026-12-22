import type { ServerResponse } from 'node:http';
import { finished } from 'node:stream';
import { KEEP_ALIVE_MS, MAX_REQUEST_BYTES, MAX_WORKING_SESSIONS, type ProjectId, type ServerEvent } from '@sidepiper/protocol';
import { PRIVATE_ANSWER } from '../http/sendJson';

const HEADERS = {
  ...PRIVATE_ANSWER,
  'Content-Type': 'text/event-stream',
  // Proxies may otherwise collect the events and pass them on late.
  'Cache-Control': 'no-store, no-transform',
  'X-Accel-Buffering': 'no',
};

/**
 * How much may wait for one client before it is cut off. One that sleeps or has a bad connection would otherwise fill the
 * memory. After it reconnects it loads the conversations again, so nothing is lost.
 *
 * This has to stay far above the largest single event, which can be a whole file for Claude to write. With less, that
 * event would cut the client off again each time it comes back. So there is room for one such event from every
 * conversation that can work at the same time.
 */
const MOST_WAITING_BYTES = MAX_WORKING_SESSIONS * MAX_REQUEST_BYTES;

export interface StreamLimits {
  /** Open streams for one project, which is one folder on one computer, and on the whole server. */
  readonly projectStreams: number;
  readonly streams: number;
  /** What may wait for all of them together. Each may hold a few large events, but not all of them at once. */
  readonly waitingBytes: number;
}

interface Stream {
  readonly project: ProjectId;
  readonly response: ServerResponse;
}

/** The open connections that events go out on. */
export class EventStreams {
  readonly #limits: StreamLimits;
  /** Oldest first, because a Set keeps the order in which they were added. */
  readonly #streams = new Set<Stream>();
  readonly #keepAlive = setInterval(() => {
    for (const { response } of this.#streams) send(response, ': keep-alive\n\n');
    this.#limitWaiting();
  }, KEEP_ALIVE_MS).unref(); // A server that could not start has to exit, and this must not hold it open.

  constructor(limits: StreamLimits) {
    this.#limits = limits;
  }

  /** Turns the response into a stream for one project. It starts with the given events, hello first. */
  open(project: ProjectId, response: ServerResponse, hello: ServerEvent, ...more: ServerEvent[]): void {
    this.#makeRoom(project);
    response.writeHead(200, HEADERS);
    response.write([hello, ...more].map(format).join(''));
    const stream = { project, response };
    this.#streams.add(stream);
    // Also fires when the client left before this line.
    finished(response, () => this.#streams.delete(stream));
  }

  /** Sends an event to everyone connected for this project, and to nobody else. */
  publish(project: ProjectId, event: ServerEvent): void {
    const text = format(event);
    for (const stream of this.#streams) {
      if (stream.project === project) send(stream.response, text);
    }
    this.#limitWaiting();
  }

  stop(): void {
    clearInterval(this.#keepAlive);
  }

  /**
   * A new stream is never refused, because it is likely a window that comes back while the server still holds its old
   * connection, which may have died without a word. That one is the oldest, so the oldest goes. Over the limit of the
   * server, it goes from the project with most, so that a project with many can't push the windows of others out.
   */
  #makeRoom(project: ProjectId): void {
    const own = this.#of(project);
    for (const stream of own.slice(0, Math.max(0, own.length - this.#limits.projectStreams + 1))) this.#close(stream);
    while (this.#streams.size >= this.#limits.streams) {
      const [oldest] = this.#mostCrowded();
      if (!oldest) return;
      this.#close(oldest);
    }
  }

  /** The streams of the project that has most, oldest first. Of two with as many, the one with the older stream. */
  #mostCrowded(): Stream[] {
    let most: Stream[] = [];
    for (const { project } of this.#streams) {
      const streams = this.#of(project);
      if (streams.length > most.length) most = streams;
    }
    return most;
  }

  #of(project: ProjectId): Stream[] {
    return [...this.#streams].filter((stream) => stream.project === project);
  }

  /** The client that reads least is cut off first, so that those that keep up miss nothing. */
  #limitWaiting(): void {
    for (;;) {
      let waiting = 0;
      let slowest: Stream | undefined;
      for (const stream of this.#streams) {
        waiting += stream.response.writableLength;
        if (stream.response.writableLength > (slowest?.response.writableLength ?? 0)) slowest = stream;
      }
      if (waiting <= this.#limits.waitingBytes || !slowest) return;
      this.#close(slowest);
    }
  }

  #close(stream: Stream): void {
    this.#streams.delete(stream);
    stream.response.destroy();
  }
}

function send(response: ServerResponse, text: string): void {
  response.write(text);
  if (response.writableLength > MOST_WAITING_BYTES) response.destroy();
}

function format(event: ServerEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
