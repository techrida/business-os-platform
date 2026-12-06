// The outbound URL guard: a server-side call to an address someone typed (a Discord webhook, a customer webhook)
// must not reach the deployment's own network (SSRF, Server-Side Request Forgery). https only, no credentials in
// the URL, and every address the name resolves to must be public. The caller then connects to the address this
// returned (postJsonPinned), so a second lookup cannot swap the target.
import { lookup } from 'node:dns/promises';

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

/** True for an IP address (no brackets) inside one of the non-public ranges. False for anything else. */
export function isNonPublicAddress(_address: string): boolean {
  throw new Error('not implemented');
}

/** The work of assertPublicHttpsUrl with the lookup as a parameter. */
export function resolvePublicHttpsUrl(
  _url: string,
  _lookupAll: LookupAll,
): Promise<{ hostname: string; address: string }> {
  throw new Error('not implemented');
}

/** Throws unless the URL is https and every address it resolves to is public. Returns the address to connect to. */
export function assertPublicHttpsUrl(url: string): Promise<{ hostname: string; address: string }> {
  return resolvePublicHttpsUrl(url, dnsLookupAll);
}
