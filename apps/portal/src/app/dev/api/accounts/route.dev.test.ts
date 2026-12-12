import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  accounts: vi.fn(),
  authorize: vi.fn(),
  login: vi.fn(),
  setCookie: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@bos/dev-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@bos/dev-accounts')>()),
  developmentAccounts: mocks.accounts,
  authorizeDevelopmentAccount: mocks.authorize,
}));
vi.mock('next/headers', () => ({ cookies: () => Promise.resolve({ set: mocks.setCookie }) }));
vi.mock('@/lib/rate-limit', () => ({
  checkLoginRateLimit: () => Promise.resolve({ allowed: true }),
}));
vi.mock('@/lib/oidc', () => ({
  beginLogin: mocks.login,
  LOGIN_COOKIE: 'portal-login',
  LOGIN_COOKIE_MAX_AGE: 600,
}));

import { GET, POST } from './route.dev';

const workspace = 'https://workspace.bos.test';
const portal = 'https://portal.bos.test';
const post = (origin = workspace, account = '123') =>
  POST(
    new Request(portal + '/dev/api/accounts', {
      method: 'POST',
      headers: { origin, host: new URL(portal).host },
      body: new URLSearchParams({ account, returnTo: '/staff-path' }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('BOS_DEV_TOOLS', '1');
  vi.stubEnv('PORTAL_PUBLIC_URL', portal);
  vi.stubEnv('OIDC_ISSUER', 'https://auth.bos.test');
  vi.stubEnv('WORKSPACE_PUBLIC_URL', workspace);
  mocks.login.mockResolvedValue({
    url: new URL('https://auth.bos.test/login'),
    binding: 'binding',
  });
  mocks.authorize.mockResolvedValue(new URL(portal + '/auth/callback'));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('portal persona switch', () => {
  it.each([
    ['customer', '/'],
    ['vendor', '/vendor'],
  ])('signs a %s into the portal', async (portalKind, returnTo) => {
    mocks.accounts.mockResolvedValue([{ id: '123', portalKind }]);
    const response = await post();
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(portal + '/auth/callback');
    expect(mocks.login).toHaveBeenCalledWith({ prompt: 'login', returnTo, devAccountSwitch: true });
    expect(mocks.setCookie).toHaveBeenCalledWith('portal-login', 'binding', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 600,
    });
  });
  it.each([
    ['customer', '/'],
    ['vendor', '/vendor'],
  ])('switches a %s from the portal itself to its landing page', async (portalKind, returnTo) => {
    mocks.accounts.mockResolvedValue([{ id: '123', portalKind }]);
    expect((await post(portal)).status).toBe(303);
    expect(mocks.login).toHaveBeenCalledWith({ prompt: 'login', returnTo, devAccountSwitch: true });
  });
  it('lists portal-local and staff cross-origin form destinations', async () => {
    mocks.accounts.mockResolvedValue([
      { id: '123', label: 'Customer', login: 'customer', portalKind: 'customer' },
      { id: '456', label: 'Vendor', login: 'vendor', portalKind: 'vendor' },
      { id: '789', label: 'Staff', login: 'staff' },
    ]);
    const res = await GET(
      new Request(portal + '/dev/api/accounts', {
        headers: { host: new URL(portal).host, 'sec-fetch-site': 'same-origin' },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      accounts: [
        {
          id: '123',
          label: 'Customer',
          login: 'customer',
          portalKind: 'customer',
          action: '/dev/api/accounts',
        },
        {
          id: '456',
          label: 'Vendor',
          login: 'vendor',
          portalKind: 'vendor',
          action: '/dev/api/accounts',
        },
        { id: '789', label: 'Staff', login: 'staff', action: workspace + '/dev/api/accounts' },
      ],
    });
  });
  it('rejects a foreign host or cross-origin GET', async () => {
    const rejectedHeaders: HeadersInit[] = [
      { host: 'elsewhere.bos.test' },
      { host: new URL(portal).host, 'sec-fetch-site': 'same-site' },
    ];
    for (const headers of rejectedHeaders) {
      expect((await GET(new Request(portal + '/dev/api/accounts', { headers }))).status).toBe(404);
    }
    expect(mocks.accounts).not.toHaveBeenCalled();
  });
  it('refuses an unrelated origin and staff accounts', async () => {
    expect((await post('https://elsewhere.bos.test')).status).toBe(403);
    expect(mocks.accounts).not.toHaveBeenCalled();
    mocks.accounts.mockResolvedValue([{ id: '123' }]);
    expect((await post()).status).toBe(403);
    expect(mocks.login).not.toHaveBeenCalled();
  });
  it.each(['0', undefined])('refuses non-dev builds (BOS_DEV_TOOLS=%s)', async (flag) => {
    vi.stubEnv('BOS_DEV_TOOLS', flag);
    expect((await post()).status).toBe(404);
    expect(
      (
        await GET(
          new Request(portal + '/dev/api/accounts', { headers: { host: new URL(portal).host } }),
        )
      ).status,
    ).toBe(404);
    expect(mocks.accounts).not.toHaveBeenCalled();
    expect(mocks.login).not.toHaveBeenCalled();
  });
});
