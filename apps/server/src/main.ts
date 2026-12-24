import { PROTOCOL_VERSION } from '@sidepiper/protocol';
import { loadAccessKey, replaceAccessKey } from './accessKey';
import { HELP, parseCommand, type ServerOptions } from './options';
import { socketFromSystemd } from './http/listen';
import { startServer } from './server';
import { OWNER_MUST_FIX, StartupError } from './startupError';
import { VERSION } from './version';

async function main(): Promise<void> {
  const command = parseCommand(process.argv.slice(2), process.env);
  switch (command.action) {
    case 'help':
      console.log(HELP);
      return;
    case 'version':
      console.log(`SidePiper server ${VERSION} (protocol ${PROTOCOL_VERSION})`);
      return;
    case 'showKey':
      console.log(loadAccessKey(command.dataDir));
      return;
    case 'newKey':
      console.log(replaceAccessKey(command.dataDir));
      return;
    case 'start':
      await start(command.options);
  }
}

async function start(options: ServerOptions): Promise<void> {
  const socket = socketFromSystemd(process.env, process.pid);
  const server = await startServer(socket === undefined ? options : { ...options, socket });
  console.log(`SidePiper server ${VERSION} is listening on ${server.url}`);
  console.log('To see the access key, run the same command with --show-key.');
  if (!server.thisMachineOnly) {
    console.warn('Warning: other machines can reach this address, and the connection is not encrypted. Leave out --host, and connect with SSH.');
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    // Once, so that asking a second time ends a server that is stuck.
    process.once(signal, () => void server.close());
  }
}

main().catch((error: unknown) => {
  const canOwnerFixIt = error instanceof StartupError;
  console.error(canOwnerFixIt ? error.message : error);
  process.exitCode = canOwnerFixIt ? OWNER_MUST_FIX : 1;
});
