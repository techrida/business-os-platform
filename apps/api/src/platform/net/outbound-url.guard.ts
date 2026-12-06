// The outbound URL guard: a server-side call to an address someone typed (a Discord webhook, a customer webhook)
// must not reach the deployment's own network (SSRF, Server-Side Request Forgery). https only, no credentials in
// the URL, and every address the name resolves to must be public. The caller then connects to the address this
// returned (postJsonPinned), so a second lookup cannot swap the target.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/** Every refusal carries one fixed message: never the URL, the host or an address (a webhook URL holds a token). */
export class OutboundUrlRefusedError extends Error {
  readonly code = 'outbound_url_refused';
}

/** All addresses of a host name. Injected in tests. */
export type LookupAll = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;

/** The real lookup: `lookup(hostname, { all: true })` from `node:dns/promises`. */
export const dnsLookupAll: LookupAll = (hostname) => lookup(hostname, { all: true });

// Private, loopback, link-local, carrier-grade, benchmark, reserved and multicast ranges: none of them is a public
// internet host, so a server-side call must never go there.
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv4');
}
BLOCKED.addAddress('::', 'ipv6');
BLOCKED.addAddress('::1', 'ipv6');
BLOCKED.addSubnet('fc00::', 7, 'ipv6');
BLOCKED.addSubnet('fe80::', 10, 'ipv6');
BLOCKED.addSubnet('ff00::', 8, 'ipv6');
// IPv6 forms that carry or reach an IPv4 address (IPv4-compatible, NAT64, 6to4), the old site-local range, and the
// documentation range: none is a public host a webhook may live on.
BLOCKED.addSubnet('::', 96, 'ipv6');
BLOCKED.addSubnet('64:ff9b::', 96, 'ipv6');
BLOCKED.addSubnet('2002::', 16, 'ipv6');
BLOCKED.addSubnet('fec0::', 10, 'ipv6');
BLOCKED.addSubnet('2001:db8::', 32, 'ipv6');

/** True for an IP address (no brackets) inside one of the non-public ranges. False for anything else. */
export function isNonPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return BLOCKED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

const refused = (reason: string): OutboundUrlRefusedError =>
  new OutboundUrlRefusedError(`outbound URL refused: ${reason}`);

/** The work of assertPublicHttpsUrl with the lookup as a parameter. */
export async function resolvePublicHttpsUrl(
  url: string,
  lookupAll: LookupAll,
): Promise<{ hostname: string; address: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw refused('not a valid URL');
  }
  if (parsed.protocol !== 'https:') throw refused('not https');
  if (parsed.username !== '' || parsed.password !== '') throw refused('carries credentials');
  // WHATWG URL keeps IPv6 hosts in brackets.
  const lower = parsed.hostname.toLowerCase();
  const hostname = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
  if (isIP(hostname) !== 0) {
    if (isNonPublicAddress(hostname)) throw refused('the host resolves to a non-public address');
    return { hostname, address: hostname };
  }
  let list: readonly { address: string; family: number }[];
  try {
    list = await lookupAll(hostname);
  } catch {
    throw refused('the host did not resolve');
  }
  const [first] = list;
  if (first === undefined) throw refused('the host did not resolve');
  // One private address refuses the whole name: a resolver that answers with several could hand out either.
  // An answer that is not an IP address is refused too: fail closed.
  if (list.some((entry) => isIP(entry.address) === 0 || isNonPublicAddress(entry.address)))
    throw refused('the host resolves to a non-public address');
  return { hostname, address: first.address };
}

/** Throws unless the URL is https and every address it resolves to is public. Returns the address to connect to. */
export function assertPublicHttpsUrl(url: string): Promise<{ hostname: string; address: string }> {
  return resolvePublicHttpsUrl(url, dnsLookupAll);
}
