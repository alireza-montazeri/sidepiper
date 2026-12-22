import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { Socket } from 'node:net';
import { onTestFinished } from 'vitest';
import { until } from '../../../../../test/support/clock';

/** One place that a connection tried to reach: an address and port, or a pipe by its name. */
export interface Place {
  readonly address: string;
  readonly port: number | null;
}

/** One connection that this process opened. */
export interface Opened {
  readonly kind: 'tcp' | 'udp';
  /** Every place it tried, in order. A name such as "localhost" can stand for several. */
  readonly tried: Place[];
  /** The name it looked up, if it had one. */
  host: string | null;
  isClosed: boolean;
}

/** What a test allows: the configured server, or an app on this computer. */
export interface Allowed {
  readonly servers: readonly URL[];
  /** Ports of apps that SidePiper started, on any address of this computer. */
  readonly appPorts: readonly number[];
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Records every connection this process opens from now until the test ends, however it is made. Node.js reports each
 * TCP connection on one channel, whether it comes from net, tls, http, https, http2, fetch or WebSocket, and each UDP
 * socket on another. Connections that other processes open, such as commands and apps, aren't seen.
 */
export function recordConnections() {
  const opened: Opened[] = [];
  const onTcp = (message: unknown) => {
    const { socket } = message as { socket: Socket };
    const entry: Opened = { kind: 'tcp', tried: [], host: null, isClosed: false };
    opened.push(entry);
    socket.on('lookup', (_error: Error | null, _address: string, _family: number, host: string) => {
      entry.host ??= host;
    });
    socket.on('connectionAttempt', (address: string, port: number | undefined) => {
      entry.tried.push({ address, port: port ?? null });
    });
    socket.once('close', () => {
      entry.isClosed = true;
    });
  };
  const onUdp = () => {
    opened.push({ kind: 'udp', tried: [], host: null, isClosed: true });
  };
  subscribe('net.client.socket', onTcp);
  subscribe('udp.socket', onUdp);
  onTestFinished(() => {
    unsubscribe('net.client.socket', onTcp);
    unsubscribe('udp.socket', onUdp);
  });

  return {
    opened,
    /**
     * Every connection that went anywhere else, each written as where it went. A connection that never got as far as an
     * address counts too, because nobody can tell where it would have gone. Waits until each has tried or ended.
     */
    async elsewhere(allowed: Allowed): Promise<string[]> {
      await until(() => opened.every(({ tried, isClosed }) => tried.length > 0 || isClosed));
      return opened.filter((entry) => !isAllowed(entry, allowed)).map(describe);
    },
  };
}

function isAllowed({ kind, tried }: Opened, { servers, appPorts }: Allowed): boolean {
  if (kind !== 'tcp' || tried.length === 0) return false;
  return tried.every(
    ({ address, port }) =>
      servers.some((server) => unbracketed(server.hostname) === address && Number(server.port) === port) ||
      (LOOPBACK.has(address) && port !== null && appPorts.includes(port)),
  );
}

function unbracketed(hostname: string): string {
  return hostname.replace(/^\[(.*)\]$/, '$1');
}

function describe({ kind, tried, host }: Opened): string {
  const places = tried.map(({ address, port }) => (port === null ? address : `${address} port ${String(port)}`));
  return `${kind} to ${places.join(' or ') || (host ?? 'an unknown place')}`;
}
