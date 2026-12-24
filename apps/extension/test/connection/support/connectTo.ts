import type { ServerEvent } from '@sidepiper/protocol';
import { expect, onTestFinished } from 'vitest';
import { until } from '../../../../../test/support/clock';
import { Connection, type ClaudeState, type ConnectionState } from '../../../src/connection/connection';
import type { Problem } from '../../../src/connection/problems';
import type { SshProgram } from '../../../src/connection/sshTunnel';

/** Has the right form, but opens nothing. */
export const SOME_KEY = 'k'.repeat(43);

/** So that a test which forgets the stand-in never reaches out with the real one. */
export const NO_SSH: SshProgram = { command: '/no/ssh/in/this/test', args: [] };

export interface Typed {
  readonly address: string;
  readonly key?: string | null;
  readonly keepTrying?: boolean;
  /** The stand-in, for an address that is reached with SSH. Without one, nothing is started. */
  readonly ssh?: SshProgram;
  /** Runs inside the report of this state, as the extension's own code does. */
  readonly whenReached?: { readonly status: ConnectionState['status']; readonly act: () => void };
}

export interface TestConnection {
  readonly connection: Connection;
  /** Every state so far, oldest first. */
  readonly states: ConnectionState[];
  /** Every event so far, oldest first. */
  readonly events: ServerEvent[];
  /** What the server said of Claude at each check, oldest first. */
  readonly claudes: ClaudeState[];
  /** Waits until the connection is in this state now. */
  readonly reached: <Status extends ConnectionState['status']>(status: Status) => Promise<ConnectionState & { status: Status }>;
  /** Waits until this many events have arrived. */
  readonly heard: (count: number) => Promise<void>;
  /** Waits until the connection has failed, and returns what the user is told. */
  readonly failure: () => Promise<Problem>;
}

/** Opens a connection to what the user typed, and closes it when the test ends. */
export function connectTo(typed: Typed): TestConnection {
  const prepared = prepareConnection(typed);
  prepared.connection.open();
  return prepared;
}

/** Sends nothing yet. */
export function prepareConnection({ address, key = SOME_KEY, keepTrying = false, ssh = NO_SSH, whenReached }: Typed): TestConnection {
  const states: ConnectionState[] = [];
  const events: ServerEvent[] = [];
  const claudes: ClaudeState[] = [];
  const connection = new Connection({
    address,
    key,
    project: 'project-one',
    keepTrying,
    ssh,
    onState(state) {
      states.push(state);
      if (state.status === whenReached?.status) whenReached.act();
    },
    onEvent: (event) => events.push(event),
    onClaude: (claude) => claudes.push(claude),
  });
  onTestFinished(() => {
    connection.close();
  });
  const reached: TestConnection['reached'] = async (status) => {
    const isReached = (state?: ConnectionState): state is ConnectionState & { status: typeof status } => state?.status === status;
    await until(() => isReached(states.at(-1)));
    const state = states.at(-1);
    if (!isReached(state)) throw new Error(`The connection left "${status}" at once.`);
    return state;
  };
  return {
    connection,
    states,
    events,
    claudes,
    reached,
    heard: (count) => until(() => events.length >= count),
    async failure() {
      const { problem } = await reached('failed');
      expect(`${problem.summary} ${problem.nextStep}`, 'a raw error code').not.toMatch(/\bE[A-Z_]{4,}|ERR_|HTTP|SSL/);
      return problem;
    },
  };
}
