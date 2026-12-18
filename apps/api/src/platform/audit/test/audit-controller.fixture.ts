import {
  type AuditEventDto,
  AuditEventDtoSchema,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { vi } from 'vitest';

import type { Principal } from '../../authz/principal';
import { AuditController } from '../audit.controller';
import type { AuditService } from '../audit.service';

export const auditFixtureId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function staffPrincipal(
  granted: readonly Permission[],
  over: Partial<Principal> = {},
): Principal {
  return {
    userId: auditFixtureId(3),
    zitadelUserId: 'z-me',
    tenantId: auditFixtureId(1),
    organizationId: auditFixtureId(2),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: auditFixtureId(9),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((p) => [p, 'all'])),
    ...over,
  };
}

let seq = 0;

/** An event as AuditService returns it, optionally carrying an `after` image. */
export function auditEventFixture(
  entityType: string,
  after: Record<string, unknown> | null = null,
): AuditEventDto {
  seq += 1;
  const canonical = after === null ? null : JSON.stringify(after);
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: auditFixtureId(1),
    organizationId: auditFixtureId(2),
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: auditFixtureId(3),
    action: `${entityType}.update`,
    entityType,
    entityId: `e-${seq}`,
    before: null,
    after,
    meta: null,
    canonical: { before: null, after: canonical, meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}

export function createAuditControllerHarness() {
  const list = vi.fn();
  /** GET v1/audit reads through listWithApprovalTypes (P7, H01; R-13); it wraps `list`, so tests keep stubbing `list`. */
  const fakeAudit = {
    list,
    listWithApprovalTypes: async (scope: unknown, q: unknown) => ({
      items: (await list(scope, q)) as unknown,
      approvalTypes: new Map<string, string>(),
    }),
    verifyChain: vi.fn(),
    page: vi.fn(),
    getEvent: vi.fn(),
    listActions: vi.fn(),
    exportCsv: vi.fn(),
  };
  const fakeTx = { execute: vi.fn().mockResolvedValue({ rows: [] }) };
  const fakeDb = { transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx)) };

  const reset = (): AuditController => {
    vi.resetAllMocks();
    fakeTx.execute.mockResolvedValue({ rows: [] });
    fakeDb.transaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx));
    return new AuditController(fakeAudit as unknown as AuditService, fakeDb as never);
  };

  return { fakeAudit, fakeTx, fakeDb, reset };
}
