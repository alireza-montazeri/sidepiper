/**
 * Whether a link's host, as `new URL(url).hostname` gives it, is this computer. VS Code opens those without asking
 * (D-26). The URL parser has already turned other ways of writing these addresses, such as `127.1`, `0x7f000001` or
 * `[::ffff:127.0.0.1]`, into the forms below. A name that only a DNS server points here, such as `127.0.0.1.nip.io`,
 * can't be known without looking it up.
 */
export function isThisComputer(hostname: string): boolean {
  // `localhost.` is the same name as `localhost`.
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '0.0.0.0' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (host === '[::1]' || host === '[::]') return true;
  // An IPv4 address inside an IPv6 one, as ::ffff:7f00:1 for 127.0.0.1, or ::ffff:0:0 for 0.0.0.0.
  const inside = /^\[::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(host);
  if (!inside) return false;
  const high = Number.parseInt(inside[1] ?? '', 16);
  const low = Number.parseInt(inside[2] ?? '', 16);
  return high >> 8 === 127 || (high === 0 && low === 0);
}
