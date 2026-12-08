import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  accounts: vi.fn(),
  authorize: vi.fn(),
  login: vi.fn(),
  setCookie: vi.fn(),
}));
vi.mock('@bos/dev-accounts', () => ({
  devToolsEnabled: () => process.env.BOS_DEV_TOOLS === '1',
  trustedDevelopmentOrigin: (value: string) => new URL(value),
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

import { POST } from './route.dev';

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
  vi.stubEnv('BOS_DEV_TOOLS', '1');
  vi.stubEnv('PORTAL_PUBLIC_URL', portal);
  vi.stubEnv('WORKSPACE_PUBLIC_URL', workspace);
  mocks.login.mockResolvedValue({
    url: new URL('https://auth.bos.test/login'),
    binding: 'binding',
  });
  mocks.authorize.mockResolvedValue(new URL(portal + '/auth/callback'));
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
    expect(mocks.login).toHaveBeenCalledWith({ prompt: 'login', returnTo });
    expect(mocks.setCookie).toHaveBeenCalledWith(
      'portal-login',
      'binding',
      expect.objectContaining({ httpOnly: true, secure: true }),
    );
  });
  it('refuses an unrelated origin, staff accounts and non-dev builds', async () => {
    expect((await post('https://elsewhere.bos.test')).status).toBe(403);
    expect(mocks.accounts).not.toHaveBeenCalled();
    mocks.accounts.mockResolvedValue([{ id: '123' }]);
    expect((await post()).status).toBe(403);
    vi.stubEnv('BOS_DEV_TOOLS', '0');
    expect((await post()).status).toBe(404);
    expect(mocks.login).not.toHaveBeenCalled();
  });
});
