// Outbound calls of adapters follow the safety rules (unit X-S06). Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/outbound-fetch.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import { outboundFetch } from './outbound-fetch';

// The real guard unless a test sets `assert` (O3 fakes a public host without a DNS lookup).
const fake = vi.hoisted(() => ({
  assert: undefined as undefined | (() => Promise<{ hostname: string; address: string }>),
}));
vi.mock('../net/outbound-url.guard', async (importOriginal) => {
  const real = await importOriginal<typeof import('../net/outbound-url.guard')>();
  return {
    ...real,
    assertPublicHttpsUrl: (url: string) => fake.assert?.() ?? real.assertPublicHttpsUrl(url),
  };
});

afterEach(() => {
  fake.assert = undefined;
  vi.restoreAllMocks();
});

describe('outboundFetch', () => {
  it('O1 http is refused', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = outboundFetch('http://example.com/');
    await expect(result).rejects.toBeInstanceOf(OutboundUrlRefusedError);
    await expect(result).rejects.toThrow('outbound URL refused: not https');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('O2 a loopback or private address is refused', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    for (const url of ['https://127.0.0.1/', 'https://10.0.0.1/']) {
      await expect(outboundFetch(url)).rejects.toThrow(
        'outbound URL refused: the host resolves to a non-public address',
      );
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('O3 the timeout and no-redirect options are passed', async () => {
    fake.assert = () => Promise.resolve({ hostname: 'api.example.com', address: '93.184.216.34' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(''));
    await outboundFetch('https://api.example.com/x', { method: 'PUT' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('https://api.example.com/x');
    expect(init).toMatchObject({ method: 'PUT', redirect: 'error' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});
