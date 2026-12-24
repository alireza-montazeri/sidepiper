import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ClaudeProgram } from './claude/claudeProgram';
import type { ServerLimits } from './limits';
import { StartupError } from './startupError';

export interface ServerOptions {
  readonly host: string;
  readonly port: number;
  readonly dataDir: string;
  readonly claude: ClaudeProgram;
  /** Where Claude Code keeps the owner's own skills. */
  readonly skillsFolder: string;
  /** A socket that is already open, to take in place of listening at host and port: the one systemd holds for the service. */
  readonly socket?: number;
  /** Only for tests. The owner gets SERVER_LIMITS. */
  readonly limits?: Partial<ServerLimits>;
}

export type Command =
  | { readonly action: 'help' }
  | { readonly action: 'version' }
  | { readonly action: 'showKey' | 'newKey'; readonly dataDir: string }
  | { readonly action: 'start'; readonly options: ServerOptions };

export const HELP = `Usage: node sidepiper-server.mjs [options]

  --host <address>   Address to listen on. Default: 127.0.0.1, which only this machine can reach
  --port <number>    Port to listen on. Default: 8765
  --data <folder>    Where the access key and conversations are kept. Default: .sidepiper in your home folder
  --claude <path>    The claude program to run. Default: claude, found the way your shell finds it
  --show-key         Print the access key and exit. Enter it in the side panel, and keep it secret
  --new-key          Replace the access key, print the new one and exit. Then restart the server: from that moment the old
                     key no longer works. VS Code reads the new one through SSH, or asks for it
  -v, --version      Print the version and exit
  -h, --help         Print this help and exit

SIDEPIPER_HOST, SIDEPIPER_PORT, SIDEPIPER_DATA and SIDEPIPER_CLAUDE set the same things. An option wins.`;

const SEE_HELP = 'Run with --help to see the options.';

/** Works out what the owner asked for. An option wins over its environment variable, which wins over the default. */
export function parseCommand(args: readonly string[], env: NodeJS.ProcessEnv): Command {
  const given = readArguments(args);
  if (given.help === true) return { action: 'help' };
  if (given.version === true) return { action: 'version' };

  const setting = (name: 'host' | 'port' | 'data' | 'claude', fallback: string): string => {
    const value = given[name];
    // An empty address would quietly mean "every address of this machine".
    if (value === '') throw new StartupError(`--${name} needs a value. ${SEE_HELP}`);
    const fromEnvironment = env[`SIDEPIPER_${name.toUpperCase()}`];
    return value ?? (fromEnvironment === '' ? undefined : fromEnvironment) ?? fallback;
  };

  const dataDir = resolve(setting('data', join(homedir(), '.sidepiper')));
  if (given['new-key'] === true) return { action: 'newKey', dataDir };
  if (given['show-key'] === true) return { action: 'showKey', dataDir };

  return {
    action: 'start',
    options: {
      host: setting('host', '127.0.0.1'),
      port: parsePort(setting('port', '8765')),
      dataDir,
      claude: { command: resolveProgram(setting('claude', 'claude')), args: [] },
      skillsFolder: join(settingsFolder(env), 'skills'),
    },
  };
}

/** Where Claude Code keeps what belongs to the owner. It goes by the same variable. */
function settingsFolder({ CLAUDE_CONFIG_DIR: folder = '' }: NodeJS.ProcessEnv): string {
  return folder === '' ? join(homedir(), '.claude') : resolve(folder);
}

function readArguments(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      options: {
        host: { type: 'string' },
        port: { type: 'string' },
        data: { type: 'string' },
        claude: { type: 'string' },
        'show-key': { type: 'boolean' },
        'new-key': { type: 'boolean' },
        version: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
      },
    }).values;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    // Node.js follows the reason with advice about quoting that doesn't apply here.
    const [reason = error.message] = error.message.split(/\.\s/);
    throw new StartupError(`${reason}. ${SEE_HELP}`);
  }
}

function parsePort(text: string): number {
  const port = Number(text);
  if (!/^\d+$/.test(text) || port > 65_535) {
    throw new StartupError(`The port must be a number from 0 to 65535, not "${text}". Set it with --port or SIDEPIPER_PORT.`);
  }
  return port;
}

/** Claude is started in other folders, so a path has to be made absolute. A bare name is looked up on the PATH. */
function resolveProgram(program: string): string {
  return basename(program) === program ? program : resolve(program);
}
