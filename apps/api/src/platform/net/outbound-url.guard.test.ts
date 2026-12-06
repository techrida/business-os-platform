// The outbound URL guard with an injected lookup: no test touches a real DNS server.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/net/outbound-url.guard.test.ts
import { describe, expect, it, vi } from 'vitest';

import { type LookupAll, OutboundUrlRefusedError, resolvePublicHttpsUrl } from './outbound-url.guard';

const NON_PUBLIC = 'outbound URL refused: the host resolves to a non-public address';

const neverLookup = (): ReturnType<typeof vi.fn<LookupAll>> =>
  vi.fn<LookupAll>(() => Promise.reject(new Error('lookup must not be called')));

const lookupGiving = (
  list: readonly { address: string; family: number }[],
): ReturnType<typeof vi.fn<LookupAll>> => vi.fn<LookupAll>(() => Promise.resolve(list));

describe('resolvePublicHttpsUrl', () => {
  it.each([
    'not a url',
    'http://example.com/x',
    'ftp://example.com/x',
    'https://user:pw@example.com/x',
  ])('refuses anything that is not a plain https URL (%s)', async (value) => {
    const lookup = neverLookup();
    await expect(resolvePublicHttpsUrl(value, lookup)).rejects.toBeInstanceOf(
      OutboundUrlRefusedError,
    );
    expect(lookup).not.toHaveBeenCalled();
  });
});
