// fetch for adapters. The URL is checked (https, every resolved address public) and redirects are refused, so a
// redirect cannot lead to an internal address. Known gap: fetch resolves the host again, so a host that changes its
// answer between the check and the connection is not caught (X-S06 spec 15 item 7).
import { assertPublicHttpsUrl } from '../net/outbound-url.guard';
import { OUTBOUND_TIMEOUT_MS } from '../net/pinned-https';

/** fetch with the outbound rules: https only, every resolved address public, 10 s timeout, no redirects. */
export async function outboundFetch(url: string, init?: RequestInit): Promise<Response> {
  await assertPublicHttpsUrl(url);
  const timeout = AbortSignal.timeout(OUTBOUND_TIMEOUT_MS);
  return fetch(url, {
    ...init,
    redirect: 'error',
    signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
  });
}
