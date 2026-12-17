import { expect, onTestFinished } from 'vitest';
import { until } from '../../../../../test/support/clock';
import { Connection, type ConnectionState } from '../../../src/connection/connection';
import type { Problem } from '../../../src/connection/problems';

/** Has the right form, but opens nothing. */
export const SOME_KEY = 'k'.repeat(43);

export interface Typed {
  readonly address: string;
  readonly key?: string;
}

export interface TestConnection {
  readonly connection: Connection;
  /** Every state so far, oldest first. */
  readonly states: ConnectionState[];
  /** Waits until the connection is in this state now. */
  readonly reached: <Status extends ConnectionState['status']>(status: Status) => Promise<ConnectionState & { status: Status }>;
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
export function prepareConnection({ address, key = SOME_KEY }: Typed): TestConnection {
  const states: ConnectionState[] = [];
  const connection = new Connection({ address, key, project: 'project-one', onState: (state) => states.push(state) });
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
    reached,
    async failure() {
      const { problem } = await reached('failed');
      expect(`${problem.summary} ${problem.nextStep}`, 'a raw error code').not.toMatch(/\bE[A-Z_]{4,}|ERR_|HTTP|SSL/);
      return problem;
    },
  };
}
