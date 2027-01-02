import type { ActivityPolicyResponse } from '@bos/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createActivityLeasePost } from './activity-lease';
import type { DiagnosticsSessionProjection } from './session-store';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';

const PROJECTION: DiagnosticsSessionProjection = {
  sub: 'sub-1',
  orgId: 'org-1',
  orgKind: 'staff',
  roles: ['founder'],
  diagAlias: UUID_1,
  diagBinding: {
    tenantId: UUID_2,
    organizationId: UUID_3,
    userId: UUID_4,
    optIn: true,
  },
  createdAt: 1_767_334_000,
  lastSeenAt: 1_767_334_000,
  accessExp: 1_767_334_001,
};

function makeRedis(policyMode: 'structured' | 'off' = 'structured') {
  return {
    mget: vi.fn(async () =>
      policyMode === 'off'
        ? [null, null]
        : [null, JSON.stringify({ mode: 'structured', policy: 3, expiresAtMs: Date.now() + 600_000 })],
    ),
  } as unknown as import('ioredis').Redis;
}

function makeReq(origin: string | null): Request {
  const headers: Record<string, string> = {};
  if (origin !== null) headers.origin = origin;
  return new Request('https://app.localhost/telemetry/activity/lease', {
    method: 'POST',
    headers,
  });
}

describe('createActivityLeasePost', () => {
  it('requires a matching Origin before reading the session', async () => {
    const read = vi.fn(async () => PROJECTION);
    const handler = createActivityLeasePost({
      surface: 'workspace',
      environment: 'prod',
      webBuild: 'v0.8.11',
      envMode: 'structured',
      expectedOrigin: 'https://app.localhost',
      readForDiagnostics: read,
      getRedis: () => makeRedis(),
      resolveOptIn: async (proj) => proj.diagBinding?.optIn ?? false,
    });

    expect((await handler(makeReq(null))).status).toBe(403);
    expect((await handler(makeReq('https://evil.example'))).status).toBe(403);
    expect(read).not.toHaveBeenCalled();

    const ok = await handler(makeReq('https://app.localhost'));
    expect(ok.status).toBe(200);
    expect(read).toHaveBeenCalledOnce();
    const body = (await ok.json()) as ActivityPolicyResponse;
    expect(body.mode).toBe('structured');
    expect(body.sessionAlias).toBe(UUID_1);
    expect(body.optIn).toBe(true);
  });

  it('reports opt-out immediately for all active sessions', async () => {
    const handler = createActivityLeasePost({
      surface: 'portal',
      environment: 'prod',
      webBuild: 'v0.8.11',
      envMode: 'structured',
      expectedOrigin: 'https://portal.localhost',
      readForDiagnostics: async () => ({
        ...PROJECTION,
        orgKind: 'customer',
        partyId: UUID_4,
        diagBinding: { ...PROJECTION.diagBinding!, optIn: false },
      }),
      getRedis: () => makeRedis(),
      resolveOptIn: async (proj) => proj.diagBinding?.optIn ?? false,
    });
    const res = await handler(makeReq('https://portal.localhost'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as ActivityPolicyResponse;
    expect(body.mode).toBe('off');
    expect(body.optIn).toBe(false);
    expect(body.leaseUntilMs).toBe(0);
    expect(body.expiresAtMs).toBe(0);
  });

  it('returns off without touching any session when the env mode is off', async () => {
    const read = vi.fn(async () => PROJECTION);
    const handler = createActivityLeasePost({
      surface: 'workspace',
      environment: 'prod',
      webBuild: 'v0.8.11',
      envMode: 'off',
      expectedOrigin: 'https://app.localhost',
      readForDiagnostics: read,
      getRedis: () => makeRedis('off'),
      resolveOptIn: async () => false,
    });
    const res = await handler(makeReq('https://app.localhost'));
    expect(res.status).toBe(200);
    expect((await res.json()) as ActivityPolicyResponse).toEqual({
      mode: 'off',
      policy: 0,
      leaseUntilMs: 0,
      expiresAtMs: 0,
    });
    expect(read).not.toHaveBeenCalled();
  });
});
