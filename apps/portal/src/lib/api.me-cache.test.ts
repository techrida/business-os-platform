import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: () => Promise.reject(new Error('no request scope')) }));
// Outside a server render React's `cache` remembers nothing. This stands in for React's request scope: each wrapped
// function keeps a memo per argument for the current request only, and `newRequest()` starts the next one.
const scope = vi.hoisted(() => ({ request: {} }));
const newRequest = () => {
  scope.request = {};
};
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  cache: <A, R>(fn: (arg: A) => R) => {
    const perRequest = new WeakMap<object, Map<A, R>>();
    return (arg: A) => {
      const memo = perRequest.get(scope.request) ?? new Map<A, R>();
      perRequest.set(scope.request, memo);
      if (!memo.has(arg)) memo.set(arg, fn(arg));
      return memo.get(arg)!;
    };
  },
}));

const { getMe } = await import('./api');
const { __resetEnvForTests } = await import('./env');

let roles = ['customer_user'];
const me = (userId: string) => ({
  userId,
  tenantId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'customer',
  partyId: '00000000-0000-4000-8000-0000000000aa',
  roles,
  correlationId: 'req-12345678',
});

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv('API_INTERNAL_URL', 'http://api:3001');
  for (const [k, v] of Object.entries({
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'client-123',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'proj-42',
    PORTAL_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://valkey.test:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  })) {
    vi.stubEnv(k, v);
  }
  __resetEnvForTests();
  newRequest();
  roles = ['customer_user'];
  fetchMock.mockReset();
  fetchMock.mockImplementation((_url, init) => {
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    return Promise.resolve(Response.json(me(auth.endsWith('token-b') ? 'user-b' : 'user-a')));
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('getMe within one request', () => {
  it('reads /v1/me once for the layout and the page, and never answers one session with another', async () => {
    const [layout, page] = await Promise.all([
      getMe({ accessToken: 'token-a' }),
      getMe({ accessToken: 'token-a' }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(page).toBe(layout);

    expect((await getMe({ accessToken: 'token-b' })).userId).toBe('user-b');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads /v1/me again in the next request, so a change since the last one shows', async () => {
    expect((await getMe({ accessToken: 'token-a' })).roles).toEqual(['customer_user']);
    roles = ['customer_admin'];
    newRequest();
    expect((await getMe({ accessToken: 'token-a' })).roles).toEqual(['customer_admin']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
