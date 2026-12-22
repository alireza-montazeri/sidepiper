import { once } from 'node:events';
import type { Server } from 'node:http';
import { isIPv6 } from 'node:net';
import { StartupError } from '../startupError';

export interface ListeningAddress {
  readonly url: string;
  /** False when other machines can reach it. */
  readonly thisMachineOnly: boolean;
}

/**
 * The socket that systemd opened for the service, as sidepiper.socket says, or undefined if there is none. systemd holds
 * it while the service restarts or is stopped by a fault, so that no other account can take the port and catch the access
 * key. Its variables go either way, all four, so that no Claude finds them.
 */
export function socketFromSystemd(env: NodeJS.ProcessEnv, pid: number): number | undefined {
  const isOurs = env.LISTEN_PID === String(pid) && env.LISTEN_FDS === '1';
  delete env.LISTEN_PID;
  delete env.LISTEN_FDS;
  delete env.LISTEN_FDNAMES;
  // Newer versions of systemd add this one too.
  delete env.LISTEN_PIDFDID;
  // systemd passes the first socket as file 3, after the standard input, output and errors.
  return isOurs ? 3 : undefined;
}

export async function listen(server: Server, { host, port, socket }: { host: string; port: number; socket?: number | undefined }): Promise<ListeningAddress> {
  try {
    const listening = once(server, 'listening');
    if (socket === undefined) server.listen(port, host);
    else server.listen({ fd: socket });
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
