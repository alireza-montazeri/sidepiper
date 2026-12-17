import type { ServerResponse } from 'node:http';
import { finished } from 'node:stream';
import { KEEP_ALIVE_MS, type ProjectId, type ServerEvent } from '@sidepiper/protocol';

const HEADERS = {
  'Content-Type': 'text/event-stream',
  // Proxies may otherwise collect the events and pass them on late.
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
};

interface Stream {
  readonly project: ProjectId;
  readonly response: ServerResponse;
}

/** The open connections that events go out on. */
export class EventStreams {
  readonly #streams = new Set<Stream>();
  readonly #keepAlive = setInterval(() => {
    for (const { response } of this.#streams) response.write(': keep-alive\n\n');
  }, KEEP_ALIVE_MS).unref(); // A server that could not start has to exit, and this must not hold it open.

  /** Turns the response into a stream for one project. It starts with the given event. */
  open(project: ProjectId, response: ServerResponse, hello: ServerEvent): void {
    response.writeHead(200, HEADERS);
    response.write(format(hello));
    const stream = { project, response };
    this.#streams.add(stream);
    // Also fires when the client left before this line.
    finished(response, () => this.#streams.delete(stream));
  }

  /** Sends an event to everyone connected for this project, and to nobody else. */
  publish(project: ProjectId, event: ServerEvent): void {
    const text = format(event);
    for (const stream of this.#streams) {
      if (stream.project === project) stream.response.write(text);
    }
  }

  stop(): void {
    clearInterval(this.#keepAlive);
  }
}

function format(event: ServerEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
