import 'reflect-metadata';

import { ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccessScope, Permission } from '@bos/contracts';

import { StepUpRequiredException } from '../../platform/auth/step-up';
import type { Principal } from '../../platform/authz/principal';
import { bindIdentity, bindPrincipal, runWithRequestStore } from '../../platform/tenancy/request-context';
import { ActivityAdminController } from './activity-admin.controller';
import type { DiagnosticsAccess } from './activity-query.service';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const SUB = 'human-sub-1';

const allGrants = new Map<Permission, AccessScope>([
  ['diagnostics.read', 'all'],
  ['diagnostics.values.read', 'all'],
  ['diagnostics.portal.read', 'all'],
  ['diagnostics.export', 'all'],
  ['diagnostics.manage', 'all'],
]);

function principal(over: Partial<Principal> = {}): Principal {
  return {
    userId: USER,
    zitadelUserId: SUB,
    tenantId: TENANT,
    organizationId: ORG,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'idp-1',
    roles: ['founder'],
    departmentId: null,
    level: 'staff',
    status: 'active',
    grants: allGrants,
    ...over,
  };
}

function withRequest<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('corr-12345678', async () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

function access(over: Partial<DiagnosticsAccess> = {}): DiagnosticsAccess {
  return {
    tenantId: TENANT,
    organizationId: ORG,
    userId: USER,
    subject: SUB,
    actor: {
      kind: 'user',
      id: USER,
      ip: null,
      userAgent: null,
      correlationId: 'corr-12345678',
    },
    orgKind: 'staff',
    partyId: null,
    allowPortal: false,
    hasValuesPermission: false,
    valuesAuthorized: false,
    grants: allGrants,
    ...over,
  };
}

const req = { auth: { userId: SUB } } as never;
const searchBody = { fromMs: 1_000, toMs: 2_000, limit: 50 };

let query: {
  authorize: ReturnType<typeof vi.fn>;
  search: ReturnType<typeof vi.fn>;
  detail: ReturnType<typeof vi.fn>;
  exportJsonl: ReturnType<typeof vi.fn>;
  recordAudit: ReturnType<typeof vi.fn>;
};
let policy: { environment: string; hardEndUtc: string; publishPolicy: ReturnType<typeof vi.fn> };
let alerts: { forScope: ReturnType<typeof vi.fn> };
let verifier: { verifyIdToken: ReturnType<typeof vi.fn> };
let controller: ActivityAdminController;

beforeEach(() => {
  query = {
    authorize: vi.fn().mockResolvedValue(access()),
    search: vi
      .fn()
      .mockResolvedValue({ items: [], nextCursor: null, truncated: false }),
    detail: vi.fn(),
    exportJsonl: vi.fn().mockResolvedValue({ content: '{"id":"x"}\n', rows: 1, truncated: false }),
    recordAudit: vi.fn().mockResolvedValue(undefined),
  };
  policy = {
    environment: 'test',
    hardEndUtc: '2027-01-31T23:59:00.000Z',
    publishPolicy: vi.fn().mockResolvedValue(undefined),
  };
  alerts = {
    forScope: vi
      .fn()
      .mockReturnValue([
        {
          rule: 'failure_burst',
          severity: 'warn',
          surface: 'workspace',
          release: 'v1',
          summary: '3 failures in 5 minutes',
        },
      ]),
  };
  verifier = {
    verifyIdToken: vi.fn().mockResolvedValue({ auth_time: Math.floor(Date.now() / 1000) }),
  };
  controller = new ActivityAdminController(
    query as never,
    policy as never,
    alerts as never,
    verifier as never,
    300,
  );
});

describe('ActivityAdminController search', () => {
  it('returns alerts from the authorized scope and never needs step-up without the values grant', async () => {
    const result = await withRequest(principal(), () => controller.search(searchBody, req, undefined));
    expect(result.alerts).toEqual([
      {
        rule: 'failure_burst',
        severity: 'warn',
        surface: 'workspace',
        release: 'v1',
        summary: '3 failures in 5 minutes',
      },
    ]);
    expect(alerts.forScope).toHaveBeenCalledWith(TENANT, ORG, false);
    expect(query.authorize).toHaveBeenCalledWith(expect.objectContaining({ subject: SUB }), 'diagnostics.read');
    expect(query.search).toHaveBeenCalledOnce();
  });

  it('verifies step-up before returning values and fails closed on a stale proof', async () => {
    query.authorize.mockResolvedValue(access({ hasValuesPermission: true }));
    await expect(
      withRequest(principal(), () => controller.search(searchBody, req, undefined)),
    ).rejects.toBeInstanceOf(StepUpRequiredException);
    expect(query.search).not.toHaveBeenCalled();

    verifier.verifyIdToken.mockRejectedValueOnce(new Error('bad token'));
    await expect(
      withRequest(principal(), () => controller.search(searchBody, req, 'a.b.c')),
    ).rejects.toBeInstanceOf(StepUpRequiredException);

    const ok = await withRequest(principal(), () =>
      controller.search(searchBody, req, 'a.b.c'),
    );
    expect(ok.items).toEqual([]);
    expect(query.search).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ valuesAuthorized: true }),
    );
  });

  it('refuses machine and non-staff callers before touching grants or storage', async () => {
    await expect(
      withRequest(principal({ machine: { apiClientId: 'c1', permissionKeys: ['diagnostics.read'] } }), () =>
        controller.search(searchBody, req, undefined),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      withRequest(principal({ orgKind: 'customer', partyId: 'party-1' }), () =>
        controller.search(searchBody, req, undefined),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query.authorize).not.toHaveBeenCalled();
  });
});

describe('ActivityAdminController export and policy', () => {
  it('requires recent step-up for export and passes live values permission only after it', async () => {
    query.authorize.mockResolvedValue(access({ hasValuesPermission: true }));
    await expect(
      withRequest(principal(), () => controller.export(searchBody, req, undefined)),
    ).rejects.toBeInstanceOf(StepUpRequiredException);
    expect(query.exportJsonl).not.toHaveBeenCalled();

    const content = await withRequest(principal(), () =>
      controller.export(searchBody, req, 'a.b.c'),
    );
    expect(content).toBe('{"id":"x"}\n');
    expect(query.exportJsonl).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ valuesAuthorized: true }),
    );
  });

  it('rejects a policy update for another environment, publishes before auditing, and accepts emergency disable', async () => {
    const body = {
      environment: 'prod',
      surface: 'workspace',
      mode: 'structured',
      expiresAtMs: Date.now() + 86_400_000,
    };
    policy.environment = 'test';
    await expect(
      withRequest(principal(), () => controller.updatePolicy(body, req, 'a.b.c')),
    ).rejects.toThrow(/environment/);
    expect(policy.publishPolicy).not.toHaveBeenCalled();

    const order: string[] = [];
    policy.publishPolicy.mockImplementationOnce(async () => {
      order.push('publish');
    });
    query.recordAudit.mockImplementationOnce(async () => {
      order.push('audit');
    });
    const okBody = {
      ...body,
      environment: 'test',
    };
    await withRequest(principal(), () => controller.updatePolicy(okBody, req, 'a.b.c'));
    expect(order).toEqual(['publish', 'audit']);

    // Failed publish must not leave a false diagnostics.policy.update audit row.
    query.recordAudit.mockClear();
    policy.publishPolicy.mockRejectedValueOnce(new Error('valkey down'));
    await expect(
      withRequest(principal(), () => controller.updatePolicy(okBody, req, 'a.b.c')),
    ).rejects.toThrow('valkey down');
    expect(query.recordAudit).not.toHaveBeenCalled();

    // Emergency disable payload with expiresAtMs: 0 publishes and audits cleanly.
    const disableRes = await withRequest(principal(), () =>
      controller.updatePolicy(
        {
          environment: 'test',
          surface: 'workspace',
          mode: 'off',
          expiresAtMs: 0,
          disabled: true,
        },
        req,
        'a.b.c',
      ),
    );
    expect(disableRes.policy).toMatchObject({ mode: 'off', expiresAtMs: 0, disabled: true });
    expect(policy.publishPolicy).toHaveBeenLastCalledWith(
      'workspace',
      expect.objectContaining({ mode: 'off', expiresAtMs: 0, disabled: true }),
      true,
    );
    expect(query.recordAudit).toHaveBeenCalledOnce();
  });
});
