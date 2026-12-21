import type { ServerResponse } from 'node:http';
import { finished } from 'node:stream';
import { KEEP_ALIVE_MS, MAX_REQUEST_BYTES, MAX_WORKING_SESSIONS, type ProjectId, type ServerEvent } from '@sidepiper/protocol';

const HEADERS = {
  'Content-Type': 'text/event-stream',
  // Proxies may otherwise collect the events and pass them on late.
  'Cache-Control': 'no-cache, no-transform',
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

interface Stream {
  readonly project: ProjectId;
  readonly response: ServerResponse;
}

/** The open connections that events go out on. */
export class EventStreams {
  readonly #streams = new Set<Stream>();
  readonly #keepAlive = setInterval(() => {
    for (const { response } of this.#streams) send(response, ': keep-alive\n\n');
  }, KEEP_ALIVE_MS).unref(); // A server that could not start has to exit, and this must not hold it open.

  /** Turns the response into a stream for one project. It starts with the given events, hello first. */
  open(project: ProjectId, response: ServerResponse, hello: ServerEvent, ...more: ServerEvent[]): void {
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
  }

  stop(): void {
    clearInterval(this.#keepAlive);
  }
}

function send(response: ServerResponse, text: string): void {
  response.write(text);
  if (response.writableLength > MOST_WAITING_BYTES) response.destroy();
}

function format(event: ServerEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
