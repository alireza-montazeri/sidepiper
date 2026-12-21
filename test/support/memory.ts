import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { settle } from './clock';

/** Bytes this program still uses, buffers included. What was dropped is cleared away first, which goes on for a moment by itself. */
export async function memoryInUse(): Promise<number> {
  setFlagsFromString('--expose-gc');
  const clearAway = runInNewContext('gc') as () => void;
  for (let round = 0; round < 4; round += 1) {
    clearAway();
    await settle();
  }
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
}
