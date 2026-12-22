import { createServer, request, type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

/** Where a request is lost: before the server sees it, or after the server answered but before the answer arrives. */
export type LostWhere = 'there' | 'back';

/** Picks requests by method and path, without the query. */
export type RequestMatch = (method: string, path: string) => boolean;

export interface Relay {
  readonly url: string;
  /** Ends every connection through it at once, as a network that drops does. New ones get through again. */
  cut(): void;
  /** Passes everything to another server from now on, as to a server that started again elsewhere. */
  retarget(target: string): void;
  /** The next request that matches is lost on the way, and its connection ends. Resolves once that has happened. */
  lose(match: RequestMatch, where: LostWhere): Promise<void>;
  /** Holds every request that matches until `release`, as a slow network does. Resolves once one is held. */
  hold(match: RequestMatch): Promise<void>;
  /** Lets held requests go on, and stops holding. */
  release(): void;
  close(): Promise<void>;
}

interface Loss {
  readonly match: RequestMatch;
  readonly where: LostWhere;
  readonly happened: () => void;
}

/**
 * Passes HTTP between a client and a server on 127.0.0.1, and can break the connection at a chosen moment. Plain
 * TypeScript that Node.js runs as it is, so the hand checks can use it too.
 */
export async function startRelay(firstTarget: string): Promise<Relay> {
  let target = firstTarget;
  const sockets = new Set<Socket>();
  const outgoing = new Set<ClientRequest>();
  const losses: Loss[] = [];
  let holding: { match: RequestMatch; held: (() => void)[]; onHeld: () => void } | undefined;

  const server = createServer((incoming, answer) => {
    const path = new URL(incoming.url ?? '/', 'http://relay').pathname;
    const method = incoming.method ?? 'GET';
    const loss = losses.find(({ match }) => match(method, path));
    if (loss) losses.splice(losses.indexOf(loss), 1);
    if (loss?.where === 'there') {
      incoming.socket.destroy();
      loss.happened();
      return;
    }
    const pass = () => {
      forward(incoming, answer, loss);
    };
    if (holding?.match(method, path) === true) {
      holding.held.push(pass);
      holding.onHeld();
    } else {
      pass();
    }
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  function forward(incoming: IncomingMessage, answer: ServerResponse, loss: Loss | undefined): void {
    const onward = request(new URL(incoming.url ?? '/', target), { method: incoming.method, headers: incoming.headers, agent: false });
    outgoing.add(onward);
    onward.on('close', () => outgoing.delete(onward));
    onward.on('error', () => incoming.socket.destroy());
    onward.on('response', (response) => {
      if (loss) {
        // The server has done what was asked. Only the answer goes missing.
        response.resume();
        response.on('end', () => {
          incoming.socket.destroy();
          loss.happened();
        });
        return;
      }
      answer.writeHead(response.statusCode ?? 502, response.headers);
      answer.flushHeaders();
      response.pipe(answer);
    });
    // A client that goes away takes the server's side with it, as a stream of events would end.
    answer.on('close', () => onward.destroy());
    incoming.pipe(onward);
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const cut = () => {
    for (const socket of sockets) socket.destroy();
    for (const onward of outgoing) onward.destroy();
  };

  return {
    url: `http://127.0.0.1:${String(port)}`,
    cut,
    retarget(next) {
      target = next;
      cut();
    },
    lose(match, where) {
      return new Promise((happened) => losses.push({ match, where, happened }));
    },
    hold(match) {
      return new Promise((onHeld) => {
        holding = { match, held: [], onHeld };
      });
    },
    release() {
      const held = holding?.held ?? [];
      holding = undefined;
      for (const pass of held) pass();
    },
    async close() {
      cut();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Matches one method and path exactly. */
export const requestTo =
  (method: string, path: string): RequestMatch =>
  (givenMethod, givenPath) =>
    givenMethod === method && givenPath === path;
