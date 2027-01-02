import { describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  readBody: vi.fn(),
  getEnv: vi.fn(),
  setDiagBinding: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('./api', () => ({ apiFetch: m.apiFetch, readBody: m.readBody }));
vi.mock('./env', () => ({ getEnv: m.getEnv }));
vi.mock('./session', () => ({ setDiagBinding: m.setDiagBinding }));

import {
  deriveDiagBindingIds,
  ensureDiagBinding,
  fetchTelemetryOptIn,
  needsDiagBindingRefresh,
  readLoginDiagBinding,
} from './diag-binding';
import type { Session } from './session';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ENTITY = '22222222-2222-4222-8222-222222222222';
const APP_USER = '33333333-3333-4333-8333-333333333333';
const PARTY = '44444444-4444-4444-8444-444444444444';

const SESSION = {
  id: 'S'.repeat(43),
  sub: 'sub-1',
  orgId: 'org-1',
  orgKind: 'staff',
  roles: ['sales'],
  accessToken: 'access-token',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
} as Session;

const ME = {
  userId: 'sub-1',
  tenantId: TENANT,
  organizationId: ENTITY,
  orgKind: 'staff' as const,
  partyId: null,
  id: APP_USER,
};

function enableDiag() {
  m.getEnv.mockReturnValue({ DIAG_ACTIVITY_MODE: 'structured' });
}

function apiOptIn(optIn: boolean) {
  m.apiFetch.mockResolvedValue(Response.json({ optIn }));
  m.readBody.mockImplementation(async (res: Response) => res.json());
}

describe('deriveDiagBindingIds', () => {
  it('requires the validated principal to match the session identity', () => {
    expect(deriveDiagBindingIds(SESSION, ME)).toEqual({
      tenantId: TENANT,
      organizationId: ENTITY,
      userId: APP_USER,
    });
    expect(deriveDiagBindingIds(SESSION, { ...ME, userId: 'other-sub' })).toBeNull();
    expect(deriveDiagBindingIds(SESSION, { ...ME, orgKind: 'customer' })).toBeNull();
    expect(deriveDiagBindingIds({ ...SESSION, orgKind: 'customer', partyId: PARTY }, { ...ME, orgKind: 'customer', partyId: null })).toBeNull();
    expect(deriveDiagBindingIds(SESSION, { ...ME, id: null })).toBeNull();
    expect(deriveDiagBindingIds(SESSION, { ...ME, tenantId: 'not-a-uuid' })).toBeNull();
  });

  it('accepts a portal session only with the matching party', () => {
    const portalIdentity = {
      sub: 'sub-1',
      orgKind: 'customer' as const,
      partyId: PARTY,
    };
    const portalMe = { ...ME, orgKind: 'customer' as const, partyId: PARTY };
    expect(deriveDiagBindingIds(portalIdentity, portalMe)).not.toBeNull();
    expect(deriveDiagBindingIds(portalIdentity, { ...portalMe, partyId: null })).toBeNull();
  });
});

describe('ensureDiagBinding', () => {
  it('does nothing while diagnostics is off', async () => {
    m.getEnv.mockClear().mockReturnValue({});
    m.apiFetch.mockClear();
    m.setDiagBinding.mockClear();
    await ensureDiagBinding(SESSION, ME);
    expect(m.apiFetch).not.toHaveBeenCalled();
    expect(m.setDiagBinding).not.toHaveBeenCalled();
  });

  it('bootstraps a missing binding through the authenticated preference lookup', async () => {
    enableDiag();
    m.apiFetch.mockClear();
    m.setDiagBinding.mockReset().mockResolvedValue(true);
    apiOptIn(true);
    await ensureDiagBinding(SESSION, ME);
    expect(m.apiFetch).toHaveBeenCalledExactlyOnceWith(
      { accessToken: 'access-token' },
      '/v1/me/telemetry',
      { method: 'GET' },
    );
    expect(m.setDiagBinding).toHaveBeenCalledExactlyOnceWith(
      {
        tenantId: TENANT,
        organizationId: ENTITY,
        userId: APP_USER,
        optIn: true,
        expiresAtMs: expect.any(Number),
      },
      'sub-1',
    );
  });

  it('skips the lookup for an unexpired matching binding and refreshes an expired one', async () => {
    enableDiag();
    m.apiFetch.mockClear();
    m.setDiagBinding.mockReset().mockResolvedValue(true);
    const bound = {
      ...SESSION,
      diagBinding: {
        tenantId: TENANT,
        organizationId: ENTITY,
        userId: APP_USER,
        optIn: true,
        expiresAtMs: Date.now() + 60_000,
      },
    };
    await ensureDiagBinding(bound, ME);
    expect(m.apiFetch).not.toHaveBeenCalled();
    expect(m.setDiagBinding).not.toHaveBeenCalled();

    const expired = {
      ...SESSION,
      diagBinding: { ...bound.diagBinding, expiresAtMs: Date.now() - 1 },
    };
    apiOptIn(false);
    await ensureDiagBinding(expired, ME);
    expect(m.apiFetch).toHaveBeenCalledOnce();
    expect(m.setDiagBinding).toHaveBeenCalledWith(
      expect.objectContaining({ optIn: false }),
      'sub-1',
    );
  });

  it('leaves telemetry off when the principal mismatches or the lookup fails', async () => {
    enableDiag();
    m.apiFetch.mockClear();
    m.setDiagBinding.mockReset();
    await ensureDiagBinding(SESSION, { ...ME, userId: 'someone-else' });
    expect(m.apiFetch).not.toHaveBeenCalled();
    expect(m.setDiagBinding).not.toHaveBeenCalled();

    m.apiFetch.mockResolvedValue(new Response(null, { status: 503 }));
    m.readBody.mockResolvedValue(null);
    await ensureDiagBinding(SESSION, ME);
    expect(m.setDiagBinding).not.toHaveBeenCalled();
  });
});

describe('preference lookup and login binding', () => {
  it('returns null for a non-OK or malformed preference response', async () => {
    m.apiFetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
    m.readBody.mockResolvedValueOnce(null);
    expect(await fetchTelemetryOptIn({ accessToken: 't' })).toBeNull();

    m.apiFetch.mockResolvedValueOnce(Response.json({ optIn: 'yes' }));
    m.readBody.mockImplementationOnce(async (res: Response) => res.json());
    expect(await fetchTelemetryOptIn({ accessToken: 't' })).toBeNull();
  });

  it('builds a login binding only when enabled and validated', async () => {
    m.getEnv.mockReturnValue({});
    expect(await readLoginDiagBinding('t', SESSION, ME)).toBeUndefined();

    enableDiag();
    apiOptIn(true);
    await expect(readLoginDiagBinding('access-token', SESSION, ME)).resolves.toEqual({
      tenantId: TENANT,
      organizationId: ENTITY,
      userId: APP_USER,
      optIn: true,
      expiresAtMs: expect.any(Number),
    });
    await expect(
      readLoginDiagBinding('access-token', SESSION, { ...ME, userId: 'other' }),
    ).resolves.toBeUndefined();
  });

  it('treats an expired or mismatched binding as needing refresh', () => {
    const ids = { tenantId: TENANT, organizationId: ENTITY, userId: APP_USER };
    expect(needsDiagBindingRefresh(SESSION, ids, 1000)).toBe(true);
    expect(
      needsDiagBindingRefresh(
        {
          diagBinding: {
            ...ids,
            optIn: true,
            expiresAtMs: 2000,
          },
        },
        ids,
        1000,
      ),
    ).toBe(false);
    expect(
      needsDiagBindingRefresh(
        {
          diagBinding: { ...ids, organizationId: PARTY, optIn: true, expiresAtMs: 2000 },
        },
        ids,
        1000,
      ),
    ).toBe(true);
  });
});
