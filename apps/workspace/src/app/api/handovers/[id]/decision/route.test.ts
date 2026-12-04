import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from '@/lib/api';
import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

import { POST } from './route';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: vi.fn(),
}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));

const fetchMock = vi.mocked(apiFetch);
const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-11-08T05:45:00.000Z';
const body = { decision: 'accept', expectedVersion: 1 };
const result = {
  id: ID,
  salesOrderId: ID,
  quotationId: null,
  customerPartyId: ID,
  status: 'accepted',
  checklist: [],
  proposedProjectManagerUserId: ID,
  submittedAt: NOW,
  submittedByUserId: ID,
  decidedAt: NOW,
  decidedByUserId: ID,
  returnReason: null,
  returnCount: 0,
  projectId: ID,
  version: 2,
};
const session = { orgKind: 'staff', accessToken: 'test-token' } as Session;
const ctx = { params: Promise.resolve({ id: ID }) };

function request(origin = 'https://app.test', raw = JSON.stringify(body), key = KEY) {
  return new Request('https://app.test/api/test', {
    method: 'POST',
    headers: { origin, 'idempotency-key': key },
    body: raw,
  });
}

beforeEach(() => {
  for (const [key, value] of Object.entries({
    API_INTERNAL_URL: 'http://api:3001',
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'c',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'p',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://v:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  }))
    vi.stubEnv(key, value);
  __resetEnvForTests();
  getSession.mockReset().mockResolvedValue(session);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  __resetEnvForTests();
});

describe('POST [id]/decision', () => {
  it('rejects unauthenticated and non-staff sessions', async () => {
    getSession.mockResolvedValueOnce(null);
    expect((await POST(request(), ctx)).status).toBe(401);
    getSession.mockResolvedValueOnce({ ...session, orgKind: 'customer' });
    expect((await POST(request(), ctx)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects cross-origin requests, invalid JSON and missing keys', async () => {
    expect((await POST(request('https://other.test'), ctx)).status).toBe(403);
    expect(getSession).not.toHaveBeenCalled();
    expect((await POST(request('https://app.test', '{'), ctx)).status).toBe(400);
    expect((await POST(request('https://app.test', JSON.stringify(body), ''), ctx)).status).toBe(
      400,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards the authenticated command, returning the parsed result without caching', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(result, { status: 201 }));
    const response = await POST(request(), ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(result);
    expect(fetchMock).toHaveBeenCalledWith(session, `/v1/handovers/${ID}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
      body: JSON.stringify(body),
    });
  });
});
