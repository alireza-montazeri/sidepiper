import { once } from 'node:events';
import { request, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { ServerEventSchema, type ServerEvent } from '@sidepiper/protocol';
import { bearer } from './send';
import type { TestServer } from './testServer';

export interface OpenStream {
  readonly status: number | undefined;
  readonly headers: IncomingHttpHeaders;
  /** Waits for the next thing on the stream: an event, or the text of a comment. */
  next(): Promise<ServerEvent | string>;
  /** Goes away without a word, as a computer that loses its network does. */
  disconnect(): void;
}

export async function openStream(server: TestServer, project: string): Promise<OpenStream> {
  const outgoing = request(`${server.url}/v1/events?project=${project}`, { headers: bearer(server.key), agent: false });
  outgoing.end();
  const [incoming] = (await once(outgoing, 'response')) as [IncomingMessage];
  // From here on, the connection ending is what a test may be waiting for.
  outgoing.on('error', () => undefined);
  const blocks = readBlocks(incoming);
  return {
    status: incoming.statusCode,
    headers: incoming.headers,
    async next() {
      const { value, done } = await blocks.next();
      if (done) throw new Error('The stream ended.');
      return value.startsWith('data: ') ? ServerEventSchema.parse(JSON.parse(value.slice('data: '.length))) : value;
    },
    disconnect() {
      outgoing.destroy();
    },
  };
}

/** Everything in a stream of Server-Sent Events ends with an empty line. */
async function* readBlocks(incoming: IncomingMessage): AsyncGenerator<string, undefined> {
  let received = '';
  incoming.setEncoding('utf8');
  for await (const text of incoming as AsyncIterable<string>) {
    received += text;
    const blocks = received.split('\n\n');
    received = blocks.pop() ?? '';
    yield* blocks;
  }
  return undefined;
}
