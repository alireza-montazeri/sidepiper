import { execFile } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

/** A port on which a program waits for connections, from this computer or from everywhere. */
export interface Listening {
  readonly port: number;
  /** The address to connect to: the loopback address of the same kind as the one it listens on. */
  readonly host: '127.0.0.1' | '::1';
  readonly pid: number;
}

/**
 * The ports that these programs listen on now, as the system sees it. Only those that this computer itself can reach are
 * listed: on its own loopback address, or on every address.
 */
export async function listeningPorts(pids: readonly number[]): Promise<Listening[]> {
  if (pids.length === 0) return [];
  const wanted = new Set(pids);
  const all = process.platform === 'win32' ? await fromNetstat() : process.platform === 'linux' ? await fromProc(wanted) : await fromLsof(pids);
  return all.filter(({ pid }) => wanted.has(pid));
}

/** The address a program listens on, as the system writes it, and where to reach it from this computer. */
function hostOf(address: string): Listening['host'] | null {
  if (address === '127.0.0.1' || address === '0.0.0.0' || address === '*') return '127.0.0.1';
  if (address === '::1' || address === '::' || address === '[::1]' || address === '[::]') return '::1';
  return null;
}

function listening(address: string, port: number, pid: number): Listening[] {
  const host = hostOf(address);
  return host === null || !Number.isInteger(port) || port <= 0 || port > 65_535 ? [] : [{ port, host, pid }];
}

/** Windows lists every connection in about 0.02 seconds. A port that listens has no other side yet. */
async function fromNetstat(): Promise<Listening[]> {
  const netstat = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'NETSTAT.EXE');
  const text = await run(netstat, ['-ano']);
  return text.split('\n').flatMap((line) => {
    // The word for the state depends on the language of Windows, so the other side tells instead.
    const [proto, local = '', remote = '', , pid = ''] = line.trim().split(/\s+/);
    if (proto !== 'TCP' || !/^(0\.0\.0\.0|\[::\]):0$/.test(remote)) return [];
    const colon = local.lastIndexOf(':');
    return listening(local.slice(0, colon), Number(local.slice(colon + 1)), Number(pid));
  });
}

/** Linux lists listening sockets in /proc/net, and which program holds each among its open files. */
async function fromProc(pids: ReadonlySet<number>): Promise<Listening[]> {
  const sockets = new Map<string, { address: string; port: number }>();
  for (const [file, isV6] of [['tcp', false], ['tcp6', true]] as const) {
    const text = await readFile(`/proc/net/${file}`, 'utf8').catch(() => '');
    for (const line of text.split('\n').slice(1)) {
      const fields = line.trim().split(/\s+/);
      const [, local = '', , state, , , , , , inode = ''] = fields;
      if (state !== '0A') continue;
      const [hex = '', port = ''] = local.split(':');
      sockets.set(inode, { address: procAddress(hex, isV6), port: parseInt(port, 16) });
    }
  }
  const found: Listening[] = [];
  for (const pid of pids) {
    const descriptors = await readdir(`/proc/${String(pid)}/fd`).catch(() => []);
    for (const descriptor of descriptors) {
      const target = await readlink(`/proc/${String(pid)}/fd/${descriptor}`).catch(() => '');
      const socket = sockets.get(/^socket:\[(\d+)\]$/.exec(target)?.[1] ?? '');
      if (socket) found.push(...listening(socket.address, socket.port, pid));
    }
  }
  return found;
}

/** Only the addresses that matter here: loopback and every address. */
function procAddress(hex: string, isV6: boolean): string {
  if (!isV6) return hex === '0100007F' ? '127.0.0.1' : hex === '00000000' ? '0.0.0.0' : hex;
  if (/^0{32}$/.test(hex)) return '::';
  if (hex === '00000000000000000000000001000000') return '::1';
  // An IPv4 address written as IPv6 by a program that listens on both kinds.
  if (hex.startsWith('0000000000000000FFFF0000')) return procAddress(hex.slice(24), false);
  return hex;
}

/** macOS has no /proc. lsof is part of it. Not tried on a Mac yet. */
async function fromLsof(pids: readonly number[]): Promise<Listening[]> {
  const text = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-F', 'pn']);
  let pid = 0;
  return text.split('\n').flatMap((line) => {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (!line.startsWith('n')) return [];
    const colon = line.lastIndexOf(':');
    return listening(line.slice(1, colon), Number(line.slice(colon + 1)), pid);
  });
}

async function run(program: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(program, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }, (_error, stdout) => {
      resolve(stdout);
    });
  });
}
