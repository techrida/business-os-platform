import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ApiError } from '@/lib/api';
import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

import { call, callList, seg } from './api-call';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const session: Session = {
  id: 'A'.repeat(43),
  sub: 'user-1',
  orgId: '11111111-1111-4111-8111-111111111111',
  orgKind: 'staff',
  roles: ['procurement'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const fetchMock = vi.fn<typeof fetch>();
const answer = (body: unknown, headers?: Record<string, string>): void => {
  fetchMock.mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: headers ?? {} })),
  );
};

async function apiError(run: () => unknown): Promise<ApiError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected an ApiError');
}

beforeEach(() => {
  vi.stubEnv('API_INTERNAL_URL', 'http://api:3001');
  for (const [k, v] of Object.entries({
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'client-123',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'proj-42',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://valkey.test:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  })) {
    vi.stubEnv(k, v);
  }
  __resetEnvForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the shared API plumbing', () => {
  it('call returns the parsed body and throws 502 on a body that breaks the schema', async () => {
    const schema = z.object({ a: z.number() });
    answer({ a: 1 });
    await expect(call(session, '/v1/x', schema)).resolves.toEqual({ a: 1 });

    answer({ a: 'x' });
    const error = await apiError(() => call(session, '/v1/x', schema));
    expect(error.status).toBe(502);
  });

  it('callList reads X-Total-Count and falls back to the row count', async () => {
    const schema = z.object({});
    answer([{}, {}], { 'x-total-count': '7' });
    expect((await callList(session, '/v1/x', schema)).total).toBe(7);

    answer([{}, {}], { 'x-total-count': 'abc' });
    expect((await callList(session, '/v1/x', schema)).total).toBe(2);
  });

  it('seg encodes ids and refuses dot segments', async () => {
    expect(seg('a/b')).toBe('a%2Fb');
    expect((await apiError(() => seg('.'))).status).toBe(404);
    expect((await apiError(() => seg('..'))).status).toBe(404);
    expect(seg('...')).toBe('...');
  });
});
