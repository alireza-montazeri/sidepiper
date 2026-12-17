import { once } from 'node:events';
import type { Server } from 'node:http';
import { isIPv6 } from 'node:net';
import { StartupError } from '../startupError';

export interface ListeningAddress {
  readonly url: string;
  /** False when other machines can reach it. */
  readonly thisMachineOnly: boolean;
}

export async function listen(server: Server, host: string, port: number): Promise<ListeningAddress> {
  try {
    const listening = once(server, 'listening');
    server.listen(port, host);
    await listening;
  } catch (error) {
    throw new StartupError(explainListenError(error as NodeJS.ErrnoException, host, port));
  }
  // From here on an error concerns one connection that could not be accepted. Without a listener it would end the server.
  server.on('error', (error) => {
    console.error(error.stack);
  });

  const bound = server.address();
  if (bound === null || typeof bound === 'string') throw new Error('The server has no network address.');
  // The address in use, not the one asked for: "localhost" could mean anything in the hosts file.
  return {
    url: `http://${isIPv6(bound.address) ? `[${bound.address}]` : bound.address}:${bound.port}`,
    thisMachineOnly: bound.address === '::1' || bound.address.startsWith('127.'),
  };
}

function explainListenError(error: NodeJS.ErrnoException, host: string, port: number): string {
  switch (error.code) {
    case 'EADDRINUSE':
      return `Port ${port} is already in use. SidePiper may be running already. Stop the other program, or choose another port with --port.`;
    case 'EACCES':
      return `This user isn't allowed to listen on port ${port}. Choose another one with --port, for example 8765.`;
    case 'EADDRNOTAVAIL':
    case 'ENOTFOUND':
      return `This machine doesn't have the address "${host}". Check --host, or leave it out to accept connections from this machine only.`;
    default:
      return `Couldn't listen on "${host}", port ${port}: ${error.message}. Check --host and --port.`;
  }
}
