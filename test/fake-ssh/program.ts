/**
 * Stands in for the `ssh` program in tests, with the server at its other end. Its complaints copy the ones that OpenSSH 9.5
 * for Windows and 10.3 gave, or that are in OpenSSH's source.
 *
 * Start it as `node program.ts <folder> <ssh's own arguments>`. Node.js runs it without a build, so apart from types it can
 * only import files that are named in full and need nothing from a package.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { SshCall, SshScenario } from './createFakeSsh';

const [folder = '.', ...given] = process.argv.slice(2);
appendFileSync(join(folder, 'calls.jsonl'), `${JSON.stringify({ pid: process.pid, args: given } satisfies SshCall)}\n`);
const calls = readFileSync(join(folder, 'calls.jsonl'), 'utf8').trim().split('\n').length;
const readScenario = () => JSON.parse(readFileSync(join(folder, 'scenario.json'), 'utf8')) as SshScenario;
const scenario = readScenario();

/** OpenSSH ends its lines this way, on every system. */
const complain = (text: string) => process.stderr.write(`${text}\r\n`);

function fail(text: string): never {
  complain(text);
  process.exit(255);
}

function run(command: string): void {
  for (const part of command.split(';').map((text) => text.trim())) {
    const [program = '', ...words] = part.split(' ');
    if (program === 'echo') console.log(words.join(' '));
    else if (program === 'cat') {
      for (const file of words) {
        const contents = scenario.files[file];
        if (contents === undefined) process.stderr.write(`cat: ${file}: No such file or directory\n`);
        else process.stdout.write(contents);
      }
    } else if (part === 'exec cat') return;
    else fail(`sh: ${program}: not found`);
  }
}

async function gettingThrough(): Promise<void> {
  const startedAt = Date.now();
  let { hangsFrom = Infinity } = scenario;
  while (calls >= hangsFrom) {
    // Ends by itself after a while, so that a failed test leaves nothing running.
    if (Date.now() - startedAt > 60_000) process.exit(3);
    await wait(10);
    try {
      ({ hangsFrom = Infinity } = readScenario());
    } catch {
      // The test is writing it just now.
    }
  }
}

if (scenario.complaint !== undefined) fail(scenario.complaint);
await gettingThrough();
const forward = /^127\.0\.0\.1:(\d+):127\.0\.0\.1:(\d+)$/.exec(given[given.indexOf('-L') + 1] ?? '');
if (!forward) fail('Bad local forwarding specification');
const [, localPort, remotePort = ''] = forward;
if (calls <= (scenario.takenPorts ?? 0)) {
  // Windows' words. Others say "Address already in use".
  complain(`bind [127.0.0.1]:${localPort ?? ''}: Permission denied`);
  complain(`channel_setup_fwd_listener_tcpip: cannot listen to port: ${localPort ?? ''}`);
  fail('Could not request local forwarding.');
}
const listener = createServer((socket) => {
  socket.on('error', () => undefined);
  const refuse = (reason: string) => {
    complain(`channel 2: open failed: ${reason}`);
    socket.destroy();
  };
  if (scenario.forbidsForwarding) {
    refuse('administratively prohibited: open failed');
    return;
  }
  const target = scenario.ports[remotePort];
  if (target === undefined) {
    refuse('connect failed: Connection refused');
    return;
  }
  const onward = connect(target, '127.0.0.1');
  onward.on('error', () => {
    refuse('connect failed: Connection refused');
  });
  socket.on('close', () => onward.destroy());
  onward.on('close', () => socket.destroy());
  socket.pipe(onward).pipe(socket);
});
listener.listen(Number(localPort), '127.0.0.1', () => {
  if (scenario.greeting !== undefined) console.log(scenario.greeting);
  run(given.at(-1) ?? '');
});
// As the command on the server does: it lasts until nobody can type to it any more.
process.stdin.resume().on('end', () => process.exit(0));
