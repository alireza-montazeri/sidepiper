import { BlockList, isIP } from 'node:net';
import {
  addressMaybeLocal,
  addressMissesSlash,
  addressMissing,
  addressNotEncrypted,
  addressOfAnotherKind,
  addressUnusable,
  addressWithSignIn,
  ProblemError,
} from './problems';

/** A server address that is safe to send the access key to. */
export interface ServerAddress {
  /** Has no slash at the end, so a path can follow it. */
  readonly url: string;
  /** What the user knows it by, such as "my-server.com". */
  readonly name: string;
  /** Anyone on the same network could read what is sent. */
  readonly warnUnencrypted: boolean;
}

type Place = 'thisComputer' | 'privateNetwork' | 'maybeLocal' | 'internet';

const THIS_COMPUTER = new BlockList();
THIS_COMPUTER.addSubnet('127.0.0.0', 8);
THIS_COMPUTER.addAddress('::1', 'ipv6');

const PRIVATE_NETWORKS = new BlockList();
PRIVATE_NETWORKS.addSubnet('10.0.0.0', 8);
PRIVATE_NETWORKS.addSubnet('172.16.0.0', 12);
PRIVATE_NETWORKS.addSubnet('192.168.0.0', 16);
PRIVATE_NETWORKS.addSubnet('100.64.0.0', 10); // Tailscale
PRIVATE_NETWORKS.addSubnet('fc00::', 7, 'ipv6');

/** Names that usually belong to a home or office network. Only an IP address proves it. */
const MAYBE_LOCAL = /^[^.]+$|\.(lan|home|internal|ts\.net)$/;

/** Throws a ProblemError if the address is unclear, or would send the access key unencrypted over the internet. */
export function readServerAddress(typed: string): ServerAddress {
  const text = typed.trim();
  if (text === '') throw new ProblemError(addressMissing());
  const scheme = /^([a-z][a-z\d+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme !== undefined && scheme !== 'https' && scheme !== 'http') throw new ProblemError(addressOfAnotherKind());
  if (scheme === undefined && /^https?:/i.test(text)) throw new ProblemError(addressMissesSlash());

  let url = parse(scheme === undefined ? `http://${text}` : text);
  const place = whereIs(url.hostname);
  if (url.username !== '' || url.password !== '') throw new ProblemError(addressWithSignIn());
  if (scheme === undefined && place === 'internet') url = parse(`https://${text}`);
  if (url.protocol === 'http:' && place === 'maybeLocal') throw new ProblemError(addressMaybeLocal(url));
  if (url.protocol === 'http:' && place === 'internet') throw new ProblemError(addressNotEncrypted(url));

  const path = url.pathname.replace(/\/+$/, '');
  return {
    url: url.origin + path,
    name: url.host + path,
    warnUnencrypted: url.protocol === 'http:' && place === 'privateNetwork',
  };
}

function parse(text: string): URL {
  if (!URL.canParse(text)) throw new ProblemError(addressUnusable());
  return new URL(text);
}

/** Decides from the host as it was read, because "10.0.example.com" only looks like a private address. */
function whereIs(hostname: string): Place {
  const host = hostname.replace(/^\[|\]$/g, '');
  const version = isIP(host);
  if (version === 0) {
    if (host === 'localhost') return 'thisComputer';
    if (host.endsWith('.local')) return 'privateNetwork';
    return MAYBE_LOCAL.test(host) ? 'maybeLocal' : 'internet';
  }
  const family = version === 6 ? 'ipv6' : 'ipv4';
  if (THIS_COMPUTER.check(host, family)) return 'thisComputer';
  return PRIVATE_NETWORKS.check(host, family) ? 'privateNetwork' : 'internet';
}

/** What the details for support say of an address. The address itself can tell who and where the user is. */
export type AddressKind = 'HTTPS' | 'this computer' | 'private network' | 'other';

export function kindOfAddress(url: string): AddressKind {
  const address = URL.parse(url);
  if (!address) return 'other';
  if (address.protocol === 'https:') return 'HTTPS';
  const place = whereIs(address.hostname);
  if (place === 'thisComputer') return 'this computer';
  return place === 'privateNetwork' ? 'private network' : 'other';
}
