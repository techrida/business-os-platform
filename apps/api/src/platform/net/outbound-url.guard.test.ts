// The outbound URL guard with an injected lookup: no test touches a real DNS server.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/net/outbound-url.guard.test.ts
import { describe, expect, it, vi } from 'vitest';

import {
  type LookupAll,
  OutboundUrlRefusedError,
  resolvePublicHttpsUrl,
} from './outbound-url.guard';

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

  it.each([
    'https://10.0.0.1/',
    'https://172.16.0.1/',
    'https://192.168.1.1/',
    'https://127.0.0.1/',
    'https://169.254.169.254/',
    'https://0.0.0.0/',
    'https://100.64.0.1/',
    'https://[::1]/',
    'https://[fc00::1]/',
    'https://[fe80::1]/',
    'https://[::ffff:10.0.0.1]/',
    'https://[::ffff:127.0.0.1]/',
  ])('refuses an address that is private, loopback, link-local or reserved (%s)', async (url) => {
    await expect(resolvePublicHttpsUrl(url, neverLookup())).rejects.toThrow(NON_PUBLIC);
  });

  it('accepts a public address without a lookup', async () => {
    const lookup = neverLookup();
    await expect(resolvePublicHttpsUrl('https://93.184.216.34/hook', lookup)).resolves.toEqual({
      hostname: '93.184.216.34',
      address: '93.184.216.34',
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('returns the first address of a name that resolves only to public addresses', async () => {
    const lookup = lookupGiving([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1::1', family: 6 },
    ]);
    await expect(resolvePublicHttpsUrl('https://Hooks.Example.com/x', lookup)).resolves.toEqual({
      hostname: 'hooks.example.com',
      address: '93.184.216.34',
    });
  });

  it('refuses a name when any of its addresses is not public', async () => {
    const lookup = lookupGiving([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]);
    await expect(resolvePublicHttpsUrl('https://hooks.example.com/x', lookup)).rejects.toThrow(
      NON_PUBLIC,
    );
  });

  it('refuses a name that does not resolve', async () => {
    const failing = vi.fn<LookupAll>(() => Promise.reject(new Error('ENOTFOUND')));
    await expect(resolvePublicHttpsUrl('https://nowhere.example/x', failing)).rejects.toThrow(
      'outbound URL refused: the host did not resolve',
    );
    await expect(
      resolvePublicHttpsUrl('https://nowhere.example/x', lookupGiving([])),
    ).rejects.toThrow('outbound URL refused: the host did not resolve');
  });

  it('the error has the code and never repeats the URL', async () => {
    const error: unknown = await resolvePublicHttpsUrl(
      'https://user:pw@secret-host.example/token-123',
      neverLookup(),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OutboundUrlRefusedError);
    const refused = error as OutboundUrlRefusedError;
    expect(refused.code).toBe('outbound_url_refused');
    for (const part of ['secret-host', 'token-123', 'pw'])
      expect(refused.message).not.toContain(part);
  });

  it.each([
    'https://[64:ff9b::a00:1]/',
    'https://[2002:a00:1::]/',
    'https://[::a00:1]/',
    'https://[fec0::1]/',
    'https://[2001:db8::1]/',
  ])('refuses IPv6 ranges that translate, tunnel or document addresses (%s)', async (url) => {
    await expect(resolvePublicHttpsUrl(url, neverLookup())).rejects.toThrow(NON_PUBLIC);
  });

  it('refuses a lookup answer that is not an IP address', async () => {
    await expect(
      resolvePublicHttpsUrl(
        'https://hooks.example.com/x',
        lookupGiving([{ address: 'nonsense', family: 4 }]),
      ),
    ).rejects.toThrow(NON_PUBLIC);
  });
});
