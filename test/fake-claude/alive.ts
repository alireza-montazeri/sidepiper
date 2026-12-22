import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';

/** What one process of the fake is known by. A process number isn't enough: Windows may soon give it to another program. */
export type Mark = string;

/** Said to a process that has to end as if it crashed. */
const CRASH = 'crash';

/** Only the process with this mark listens here, and the system closes it however that process ends. */
function addressOf(folder: string, mark: Mark): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\sidepiper-fake-${mark}` : join(folder, 'alive', mark);
}

/** Shows that this process runs, for as long as it does, and ends it when it is told to. */
export async function showAlive(folder: string): Promise<Mark> {
  const mark = randomBytes(8).toString('hex');
  const server = createServer((asking) => {
    asking.unref();
    asking.on('error', () => undefined);
    asking.on('data', (said) => {
      if (String(said) === CRASH) process.kill(process.pid, 'SIGKILL');
    });
  });
  server.listen(addressOf(folder, mark));
  await once(server, 'listening');
  // It ends when it has nothing else to do, as the real program does.
  server.unref();
  return mark;
}

export async function isAlive(folder: string, mark: Mark): Promise<boolean> {
  return reach(folder, mark);
}

/** Ends the process at once, without a chance to say or save anything. Nothing happens if it has ended already. */
export async function crash(folder: string, mark: Mark): Promise<void> {
  await reach(folder, mark, CRASH);
}

/** Whether the process answered. With something to say, it waits until the process is gone. */
async function reach(folder: string, mark: Mark, message?: string): Promise<boolean> {
  const connection = connect(addressOf(folder, mark));
  try {
    await once(connection, 'connect');
  } catch {
    return false;
  }
  if (message !== undefined) {
    const gone = new Promise((resolve) => connection.once('close', resolve));
    // The process ends in the middle of the connection.
    connection.on('error', () => undefined);
    connection.resume();
    connection.write(message);
    await gone;
  }
  connection.destroy();
  return true;
}
