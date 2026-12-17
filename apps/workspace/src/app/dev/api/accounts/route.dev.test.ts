import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: () => Promise.resolve({ set: vi.fn() }) }));
vi.mock('@/lib/rate-limit', () => ({
  checkLoginRateLimit: () => Promise.resolve({ allowed: true }),
}));
vi.mock('@/lib/oidc', () => ({ LOGIN_COOKIE: 'login', LOGIN_COOKIE_MAX_AGE: 600 }));
// The real return-path check runs; only the identity-provider round trip is replaced.
vi.mock('@/dev/accounts.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/dev/accounts.server')>()),
  localDevelopmentRequest: () => true,
  switchDevelopmentAccount: vi.fn(() =>
    Promise.resolve({
      callback: new URL('https://app.p1.bos.test/auth/callback?code=c&state=s'),
      binding: 'b',
    }),
  ),
}));

import { switchDevelopmentAccount } from '@/dev/accounts.server';

import { POST } from './route.dev';

const workspace = 'https://app.p1.bos.test';
const post = (fields: Record<string, string>, origin = workspace) =>
  POST(
    new Request('https://app.p1.bos.test/dev/api/accounts', {
      method: 'POST',
      headers: { origin },
      body: new URLSearchParams(fields),
    }),
  );

beforeEach(() => {
  vi.stubEnv('WORKSPACE_PUBLIC_URL', workspace);
  vi.mocked(switchDevelopmentAccount).mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /dev/api/accounts: the page after the switch', () => {
  it('signs the new account in on the page the switch was made from, query included', async () => {
    const res = await post({ account: '123', returnTo: '/inbox/ee82db59?tab=history' });
    expect(res.status).toBe(303);
    expect(switchDevelopmentAccount).toHaveBeenCalledWith('123', '/inbox/ee82db59?tab=history');
  });

  it('returns to Overview from a portal form even if it includes a portal path', async () => {
    expect(
      (await post({ account: '123', returnTo: '/vendor/invoices' }, 'https://portal.bos.test'))
        .status,
    ).toBe(303);
    expect(switchDevelopmentAccount).toHaveBeenCalledWith('123', '/');
  });

  it('falls back to Overview for a missing or unsafe return path', async () => {
    await post({ account: '123' });
    await post({ account: '123', returnTo: '//evil.test/x' });
    await post({ account: '123', returnTo: '/%2F%2Fevil.test' });
    expect(vi.mocked(switchDevelopmentAccount).mock.calls).toEqual([
      ['123', '/'],
      ['123', '/'],
      ['123', '/'],
    ]);
  });
});
