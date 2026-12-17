import { Connection, type ConnectionState } from '../../../src/connection/connection';
import type { Problem } from '../../../src/connection/problems';

export interface TestConnection {
  readonly connection: Connection;
  /** Every state so far, oldest first. */
  readonly states: ConnectionState[];
}

/** Opens a connection to what the user typed. */
export function connectTo({ address }: { readonly address: string }): TestConnection {
  const states: ConnectionState[] = [];
  const connection = new Connection({ address, onState: (state) => states.push(state) });
  connection.open();
  return { connection, states };
}

/** The problem the user sees now. */
export function problemIn(states: readonly ConnectionState[]): Problem {
  const state = states.at(-1);
  if (state?.status !== 'failed') throw new Error(`The connection is ${state?.status ?? 'not open'}, not failed.`);
  return state.problem;
}
