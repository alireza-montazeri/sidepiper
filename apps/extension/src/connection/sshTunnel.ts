import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { homedir } from 'node:os';
import { AccessKeySchema } from '@sidepiper/protocol';
import { commandEnvironment } from '../commands/environment';
import { explainFailure } from './explainFailure';
import { explainSsh } from './explainSsh';
import type { Login } from './login';
import { notRunning, notSetUp, ProblemError, sshFailed, sshForbidsForwarding, sshMissing, type Problem } from './problems';
import type { ServerAddress, SshTarget } from './serverAddress';

/** How to start ssh. */
export interface SshProgram {
  readonly command: string;
  /** Come before SidePiper's own. */
  readonly args: readonly string[];
}

/** An open SSH connection, with SidePiper's server at the other end. */
export interface Tunnel {
  readonly login: Login;
  /** The port of SidePiper on the server. The next connection starts there. */
  readonly serverPort: number;
  /** Says why a request through it failed. */
  explain(error: unknown): Promise<Problem>;
  close(): void;
}

export interface TunnelOptions {
  readonly server: ServerAddress;
  readonly target: SshTarget;
  /** Where SidePiper was found last on this server. */
  readonly serverPort: number;
  readonly program: SshProgram;
  /** Runs before each start of ssh, of which one connection may need several. */
  readonly onStart: () => void;
  /** Ends it, whether it is open already or not. */
  readonly signal: AbortSignal;
}

/** What the installer gives SidePiper. */
export const USUAL_SERVER_PORT = 8765;

/**
 * The user's own settings, keys, agent and known servers apply, because it is their ssh. Only what would make it ask, stay
 * without its forwarding, or give the server more than it needs is set here.
 */
const OPTIONS: Readonly<Record<string, string>> = {
  // Nobody could answer a question.
  BatchMode: 'yes',
  // Without it, ssh goes on when another program has the port, and that program would get the access key.
  ExitOnForwardFailure: 'yes',
  ConnectTimeout: '15',
  ServerAliveInterval: '15',
  ServerAliveCountMax: '3',
  // One that is shared with a terminal would outlive SidePiper, and end when the terminal does.
  ControlMaster: 'no',
  ControlPath: 'none',
  ForwardAgent: 'no',
  ForwardX11: 'no',
  PermitLocalCommand: 'no',
  RemoteCommand: 'none',
  // Says why a connection failed, whatever the user's settings hide.
  LogLevel: 'INFO',
};

const SETTINGS_FOLLOW = 'sidepiper-settings';
const KEY_FOLLOWS = 'sidepiper-key';
const END = 'sidepiper-end';

/**
 * Only reads. It works in every common shell, whatever that prints first. The last part waits until ssh ends, which it does
 * by itself when VS Code is gone, because then nobody holds its input open.
 */
const COMMAND = `echo; echo ${SETTINGS_FOLLOW}; cat /opt/sidepiper/settings; echo ${KEY_FOLLOWS}; cat .sidepiper/access-key; echo; echo ${END}; exec cat`;

/** Below the ports that systems give out by themselves, so that one is rarely taken. */
const LOCAL_PORTS = [20_000, 32_768] as const;

const MAX_STARTS = 6;
const MAX_OUTPUT_LENGTH = 64 * 1024;

/** The one that comes with the system, by its whole path, so that nothing in the open project can take its place. */
export function systemSsh(): SshProgram {
  const isWindows = process.platform === 'win32';
  return { command: isWindows ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\OpenSSH\\ssh.exe` : '/usr/bin/ssh', args: [] };
}

/**
 * Connects with SSH, and reads there which port SidePiper has and its access key. The key is only ever in memory. Throws a
 * ProblemError, or whatever ended the signal.
 */
export async function openTunnel(options: TunnelOptions): Promise<Tunnel> {
  let { serverPort } = options;
  for (let start = 1; start <= MAX_STARTS; start++) {
    options.onStart();
    const opened = await startSsh({ ...options, serverPort });
    if (opened === 'portTaken') continue;
    if (opened.tunnel.serverPort === serverPort) return opened.tunnel;
    // Which port it is can only be read once connected.
    opened.tunnel.close();
    ({ serverPort } = opened.tunnel);
  }
  throw new ProblemError(sshFailed(options.server));
}

function startSsh({ server, target, serverPort, program, signal }: TunnelOptions): Promise<{ readonly tunnel: Tunnel } | 'portTaken'> {
  const localPort = randomInt(...LOCAL_PORTS);
  const ssh = spawn(program.command, [...program.args, ...sshArguments(target, localPort, serverPort)], {
    // Not the project, whose files have no say in this.
    cwd: homedir(),
    env: commandEnvironment(process.env),
    signal,
    windowsHide: true,
  });
  let output = '';
  let complaints = '';
  let hasEnded = false;
  let isOpen = false;
  ssh.stdout.setEncoding('utf8');
  ssh.stderr.setEncoding('utf8');
  // It may be gone when its input is closed.
  ssh.stdin.on('error', () => undefined);
  ssh.stderr.on('data', (text: string) => {
    complaints = (complaints + text).slice(-MAX_OUTPUT_LENGTH);
  });
  const close = () => {
    ssh.stdin.end();
    ssh.kill();
  };

  return new Promise((resolve, reject) => {
    ssh.on('error', (error: NodeJS.ErrnoException) => {
      hasEnded = true;
      reject(error.code === 'ENOENT' ? new ProblemError(sshMissing()) : error);
    });
    ssh.on('close', () => {
      hasEnded = true;
      if (/Could not request local forwarding|cannot listen to port/.test(complaints)) resolve('portTaken');
      else reject(new ProblemError(explainSsh(complaints, server)));
    });
    ssh.stdout.on('data', (text: string) => {
      if (isOpen) return;
      output += text;
      const found = readOutput(output);
      if (!found && output.length <= MAX_OUTPUT_LENGTH) return;
      isOpen = true;
      output = '';
      if (!found?.key) {
        close();
        reject(new ProblemError(found ? notSetUp(server) : sshFailed(server)));
        return;
      }
      resolve({
        tunnel: {
          login: { url: `http://127.0.0.1:${localPort}`, key: found.key, server },
          serverPort: found.serverPort,
          async explain(error) {
            // ssh tells why in words of its own, which may arrive a moment after the request has failed.
            await new Promise((done) => setTimeout(done, 100));
            if (complaints.includes('administratively prohibited')) return sshForbidsForwarding(server);
            if (complaints.includes('open failed: connect failed')) return notRunning(server);
            return hasEnded ? explainSsh(complaints, server) : explainFailure(error, server);
          },
          close,
        },
      });
    });
  });
}

function sshArguments({ destination, port }: SshTarget, localPort: number, serverPort: number): string[] {
  return [
    '-T',
    ...Object.entries(OPTIONS).flatMap(([name, value]) => ['-o', `${name}=${value}`]),
    '-L',
    `127.0.0.1:${localPort}:127.0.0.1:${serverPort}`,
    ...(port === null ? [] : ['-p', port]),
    // Nothing after this is an option, whatever it looks like.
    '--',
    destination,
    COMMAND,
  ];
}

/** Null until all of it has arrived. The key is null if there is none that could be one. */
function readOutput(output: string): { readonly serverPort: number; readonly key: string | null } | null {
  const lines = output.split(/\r?\n/);
  const settingsAt = lines.lastIndexOf(SETTINGS_FOLLOW);
  const keyAt = lines.indexOf(KEY_FOLLOWS, settingsAt);
  const endAt = lines.indexOf(END, keyAt);
  if (settingsAt === -1 || keyAt === -1 || endAt === -1) return null;
  const port = /^PORT=(\d{1,5})$/m.exec(lines.slice(settingsAt, keyAt).join('\n'))?.[1];
  const key = AccessKeySchema.safeParse(lines.slice(keyAt + 1, endAt).join('\n').trim());
  return { serverPort: Number(port ?? USUAL_SERVER_PORT), key: key.data ?? null };
}
