import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('node:fs/promises', () => ({ readFile: vi.fn().mockResolvedValue('private-login-token') }));
vi.mock('@/lib/oidc', () => ({ beginLogin: vi.fn() }));
import { beginLogin } from '@/lib/oidc';
import {
  developmentAccounts,
  devSwitchReturnTo,
  localDevelopmentRequest,
  pickerAccounts,
  switchDevelopmentAccount,
} from './accounts.server';
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('WORKSPACE_PUBLIC_URL', 'https://app.p1.bos.test');
  vi.stubEnv('OIDC_ISSUER', 'https://auth.p1.bos.test');
  vi.stubEnv('BOS_DEV_LOGIN_CLIENT_TOKEN_FILE', '/private/token');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const request = (origin = 'https://app.p1.bos.test', host = 'app.p1.bos.test') =>
  new Request('http://internal/dev/api/accounts', { headers: { host, origin } });
describe('development identity boundary', () => {
  it('accepts configured local stack and rejects foreign origin/host and production', () => {
    expect(localDevelopmentRequest(request(), true)).toBe(true);
    expect(localDevelopmentRequest(request('https://evil.test'), true)).toBe(false);
    expect(
      localDevelopmentRequest(request('https://app.p1.bos.test', 'app.other.bos.test'), true),
    ).toBe(false);
    vi.stubEnv('WORKSPACE_PUBLIC_URL', 'https://example.com');
    expect(localDevelopmentRequest(request(), true)).toBe(false);
    vi.stubEnv('NODE_ENV', 'production');
    expect(localDevelopmentRequest(request(), true)).toBe(false);
  });
  it('requires exact explicit HTTPS trust and preserves host, port, origin and production boundaries', () => {
    const app = 'https://dev-host.example.net:8443';
    const issuer = 'https://dev-host.example.net:8444';
    vi.stubEnv('WORKSPACE_PUBLIC_URL', app);
    vi.stubEnv('OIDC_ISSUER', issuer);
    const req = (origin = app, host = new URL(app).host) => request(origin, host);
    expect(localDevelopmentRequest(req(), true)).toBe(false);
    vi.stubEnv('BOS_DEV_TRUSTED_ORIGINS', `${app},${issuer}`);
    expect(localDevelopmentRequest(req(), true)).toBe(true);
    expect(localDevelopmentRequest(req(issuer), true)).toBe(false);
    expect(localDevelopmentRequest(req(app, 'dev-host.example.net:9443'), true)).toBe(false);
    expect(localDevelopmentRequest(req('https://other.example.net:8443'), true)).toBe(false);
    expect(
      localDevelopmentRequest(new Request(app, { headers: { host: new URL(app).host } }), true),
    ).toBe(false);
    expect(
      localDevelopmentRequest(
        new Request(app, {
          headers: { host: new URL(app).host, origin: app, 'sec-fetch-site': 'cross-site' },
        }),
        true,
      ),
    ).toBe(false);
    vi.stubEnv('NODE_ENV', 'production');
    expect(localDevelopmentRequest(req(), true)).toBe(false);
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('WORKSPACE_PUBLIC_URL', app.replace('https:', 'http:'));
    expect(localDevelopmentRequest(req(), true)).toBe(false);
  });

  it('keeps privileged identity calls on a validated internal base with redirects refused', async () => {
    vi.stubEnv('BOS_DEV_IDENTITY_API_URL', 'https://auth.p1.bos.test');
    vi.stubEnv('OIDC_ISSUER', 'https://dev-host.example.net:8444');
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ result: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await developmentAccounts();
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://auth.p1.bos.test/zitadel.user.v2.UserService/ListUsers'),
      expect.objectContaining({ redirect: 'error' }),
    );
    vi.stubEnv('BOS_DEV_IDENTITY_API_URL', 'https://untrusted.example');
    await expect(developmentAccounts()).rejects.toThrow('Untrusted development origin');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.stubEnv('NODE_ENV', 'production');
    await expect(developmentAccounts()).rejects.toThrow('Development only');
  });

  it('uses the portal form for external organizations and the workspace form for staff', async () => {
    vi.stubEnv('ZITADEL_CUSTOMER_ORG_ID', 'org-c');
    vi.stubEnv('ZITADEL_VENDOR_ORG_ID', 'org-v');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.bos.test');
    const result = ['org-c', 'org-v', 'org-staff'].map((owner, i) => ({
      userId: String(i + 1),
      username: 'user' + i,
      preferredLoginName: 'user' + i,
      human: {},
      state: 'USER_STATE_ACTIVE',
      details: { resourceOwner: owner },
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ result }))),
    );
    expect((await pickerAccounts()).map(({ action }) => action)).toEqual([
      'https://portal.bos.test/dev/api/accounts',
      'https://portal.bos.test/dev/api/accounts',
      '/dev/api/accounts',
    ]);
  });

  it('allows only the exact trusted portal origin for the account switch POST, not other dev routes', () => {
    const portal = 'https://portal.bos.test';
    vi.stubEnv('PORTAL_PUBLIC_URL', portal);
    const req = new Request('https://app.p1.bos.test/dev/api/accounts', {
      method: 'POST',
      headers: { host: 'app.p1.bos.test', origin: portal, 'sec-fetch-site': 'cross-site' },
    });
    expect(localDevelopmentRequest(req, true, true)).toBe(true);
    expect(localDevelopmentRequest(req, true)).toBe(false);
    expect(localDevelopmentRequest(req)).toBe(false);
    expect(localDevelopmentRequest(request('https://other.bos.test'), true, true)).toBe(false);
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://untrusted.example');
    expect(localDevelopmentRequest(request('https://untrusted.example'), true, true)).toBe(false);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BOS_DEV_TOOLS', '0');
    expect(localDevelopmentRequest(req, true, true)).toBe(false);
  });

  it('rejects missing origin and cross-site fetches', () => {
    expect(
      localDevelopmentRequest(
        new Request('https://app.p1.bos.test', { headers: { host: 'app.p1.bos.test' } }),
        true,
      ),
    ).toBe(false);
    expect(
      localDevelopmentRequest(
        new Request('https://app.p1.bos.test', {
          headers: {
            host: 'app.p1.bos.test',
            origin: 'https://app.p1.bos.test',
            'sec-fetch-site': 'cross-site',
          },
        }),
        true,
      ),
    ).toBe(false);
  });
  it('discovers manual humans, strips secrets and revalidates disabled users before starting login', async () => {
    const user = {
      userId: '123',
      username: 'manual',
      preferredLoginName: 'manual@test',
      state: 'USER_STATE_ACTIVE',
      human: { profile: { displayName: 'Manual user' }, password: 'never-expose' },
    };
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(
          JSON.stringify({
            result: [
              user,
              { ...user, userId: '456', state: 'USER_STATE_INACTIVE' },
              { ...user, userId: '789', human: undefined, machine: {} },
            ],
          }),
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await developmentAccounts()).toEqual([
      { id: '123', label: 'Manual user', login: 'manual@test' },
    ]);
    await expect(switchDevelopmentAccount('456')).rejects.toThrow('Unavailable account');
    expect(beginLogin).not.toHaveBeenCalled();
  });
  it('completes a real auth request with only a user check and exposes only callback and binding', async () => {
    vi.stubEnv('OIDC_REDIRECT_URI', 'https://app.p1.bos.test/auth/callback');
    vi.mocked(beginLogin).mockResolvedValue({
      url: new URL('https://auth.p1.bos.test/oauth/v2/authorize'),
      binding: 'browser-binding',
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          result: [
            {
              userId: '123',
              username: 'manual',
              preferredLoginName: 'manual@test',
              state: 'USER_STATE_ACTIVE',
              human: {},
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: '/login?authRequestID=real-request' },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ sessionId: 'private-id', sessionToken: 'private-token' }),
      )
      .mockResolvedValueOnce(
        Response.json({
          callbackUrl: 'https://app.p1.bos.test/auth/callback?code=real-code&state=real-state',
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const result = await switchDevelopmentAccount('123');
    expect(Object.keys(result).sort()).toEqual(['binding', 'callback']);
    expect(result.binding).toBe('browser-binding');
    expect(result.callback.pathname).toBe('/auth/callback');
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      body: JSON.stringify({ checks: { user: { userId: '123' } }, lifetime: '600s' }),
    });
    expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({
      body: JSON.stringify({ session: { sessionId: 'private-id', sessionToken: 'private-token' } }),
    });
  });
  it('rejects an authorization redirect to a different identity instance before creating a session', async () => {
    vi.mocked(beginLogin).mockResolvedValue({
      url: new URL('https://auth.p1.bos.test/oauth/v2/authorize'),
      binding: 'browser-binding',
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          result: [
            {
              userId: '123',
              username: 'manual',
              preferredLoginName: 'manual@test',
              state: 'USER_STATE_ACTIVE',
              human: {},
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://foreign.bos.test/login?authRequestID=foreign-request' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(switchDevelopmentAccount('123')).rejects.toThrow('Unexpected login origin');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('the page a dev account switch returns to', () => {
  it('starts the login with the page to return to', async () => {
    vi.mocked(beginLogin).mockRejectedValue(new Error('stop after beginLogin'));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          result: [
            {
              userId: '123',
              username: 'f2',
              preferredLoginName: 'f2@test',
              state: 'USER_STATE_ACTIVE',
              human: {},
            },
          ],
        }),
      ),
    );
    await expect(switchDevelopmentAccount('123', '/inbox/ee82db59?tab=history')).rejects.toThrow(
      'stop after beginLogin',
    );
    expect(beginLogin).toHaveBeenCalledWith({
      prompt: 'login',
      returnTo: '/inbox/ee82db59?tab=history',
      devAccountSwitch: true,
    });
  });

  it('keeps a same-origin path and query, and sends anything else to Overview', () => {
    expect(devSwitchReturnTo('/inbox/ee82db59-bb56-4d73-898c-d0c1827d91ae?tab=history')).toBe(
      '/inbox/ee82db59-bb56-4d73-898c-d0c1827d91ae?tab=history',
    );
    expect(devSwitchReturnTo('/invoices?status=draft&page=2')).toBe(
      '/invoices?status=draft&page=2',
    );
    // A literal `%` in the path or query comes back as it was.
    for (const kept of [
      '/invoices?q=50%25',
      '/files/100%25',
      '/files/100%25?q=50%',
      '/files/100%25%20complete',
    ]) {
      expect(devSwitchReturnTo(kept), kept).toBe(kept);
    }
    for (const unsafe of [
      null,
      '',
      'inbox',
      '//evil.test/x',
      'https://evil.test/x',
      'javascript:alert(1)',
      '/\\evil.test',
      '/%2F%2Fevil.test',
      '/%252F%252Fevil.test',
      '/%5Cevil.test',
      '/a/..//evil.test',
      '/\t/evil.test',
      // Pages a switch must not land on: sign-in plumbing, the dev pages and the no-access screens.
      '/auth/logout',
      '/auth/callback?code=x',
      '/dev/personas',
      '/no-access',
      '/staff-only',
      // The same pages spelled with percent-encoding, which the router decodes.
      '/%61uth/login',
      '/%2561uth/login',
      '/auth%2Flogin',
      '/%64ev/personas',
      '/no%2Daccess',
      '/%25%36%31uth/login',
      '/%61uth/login?q=50%',
      '/%2F%2Fevil.test?q=50%25',
      '/x/..%2fauth/login',
      '/x/..%252fdev/personas',
      // Reached only by decoding, normalising and decoding again.
      '/x%252fy/%252e%252e/%2561uth/login',
      '/x%252fy/%252e%252e/%2564ev/personas',
      '/x%252fy/%252e%252e/no%252daccess',
      '/x%252fy/%252e%252e/staff%252donly',
    ]) {
      expect(devSwitchReturnTo(unsafe), String(unsafe)).toBe('/');
    }
  });
});
