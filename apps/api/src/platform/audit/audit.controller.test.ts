// Unit tests for AuditController (fakes, no database, no request).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/audit.controller.test.ts
//
// The controller's job is validation and scope: a malformed query is a 400 before the service is touched, and
// the tenant always comes from ctx(), never from the query string. The SQL side is covered by
// audit.service.test.ts.
import {
  type AuditEventDto,
  AuditEventDtoSchema,
  PERMISSIONS,
  type Permission,
  type Scope,
} from '@bos/contracts';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import { AuditController } from './audit.controller';
import {
  AuditNewestFirstTooLargeError,
  type AuditService,
  AuditVerifyTooSlowError,
  encodeAuditCursor,
} from './audit.service';
import { PEOPLE_AUDIT_RECORD_TYPES } from './people-redaction';

const caller = { tenantId: 't-caller', organizationId: 'o-caller' };

let principalNow: Principal | undefined;
vi.mock('../tenancy/request-context', () => ({
  ctx: () => ({ ...caller, correlationId: 'corr-k' }),
  currentPrincipal: () => principalNow,
}));

function staff(granted: Permission[], over: Partial<Principal> = {}): Principal {
  return {
    userId: '00000000-0000-4000-8000-000000000003',
    zitadelUserId: 'z-me',
    tenantId: '00000000-0000-4000-8000-000000000001',
    organizationId: '00000000-0000-4000-8000-000000000002',
    orgKind: 'staff',
    partyId: null,
    idpOrgId: '00000000-0000-4000-8000-000000000009',
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((p) => [p, 'all'])),
    ...over,
  };
}

let seq = 0;
/** An event as AuditService returns it. */
function event(entityType: string): AuditEventDto {
  seq += 1;
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: '00000000-0000-4000-8000-000000000001',
    organizationId: '00000000-0000-4000-8000-000000000002',
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: '00000000-0000-4000-8000-000000000003',
    action: `${entityType}.update`,
    entityType,
    entityId: `e-${seq}`,
    before: null,
    after: null,
    meta: null,
    canonical: { before: null, after: null, meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}

const PEOPLE_TYPE = [...PEOPLE_AUDIT_RECORD_TYPES][0] ?? '';

const list = vi.fn();
/** GET v1/audit reads through listWithApprovalTypes (P7, H01; R-13); it wraps `list`, so the tests keep stubbing `list`. */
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
/** The pool the export opens its transaction on; every statement answers no rows. */
const fakeTx = { execute: vi.fn().mockResolvedValue({ rows: [] }) };
const fakeDb = { transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx)) };
let controller: AuditController;

beforeEach(() => {
  vi.resetAllMocks();
  principalNow = undefined;
  fakeTx.execute.mockResolvedValue({ rows: [] });
  fakeDb.transaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx));
  controller = new AuditController(fakeAudit as unknown as AuditService, fakeDb as never);
});

describe('GET /v1/audit/verify', () => {
  it.each(['2025-13', '2025-00', '2025-1', '25-01', '2025-01-01', '', 'january', '2025/01'])(
    'answers 400 for the month %j, before touching the service',
    async (month) => {
      await expect(controller.verify({ month })).rejects.toBeInstanceOf(BadRequestException);
      expect(fakeAudit.verifyChain).not.toHaveBeenCalled();
    },
  );

  it('answers 400 when the month is missing', async () => {
    await expect(controller.verify({})).rejects.toBeInstanceOf(BadRequestException);
  });

  it('verifies the caller tenant, whatever tenantId the query carries', async () => {
    fakeAudit.verifyChain.mockResolvedValue({ ok: true });
    await controller.verify({ month: '2025-07', tenantId: 't-someone-else' });
    expect(fakeAudit.verifyChain).toHaveBeenCalledWith('t-caller', '2025-07');
  });

  it('GET /v1/audit/verify answers 503 with the honest message when the check is too slow', async () => {
    fakeAudit.verifyChain.mockRejectedValue(new AuditVerifyTooSlowError('2026-11'));
    const error: unknown = await controller.verify({ month: '2026-11' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).message).toBe(
      'Checking 2026-11 took longer than 30 seconds, so it was stopped. Trying again will not help. The monthly seal job checks each closed month on the worker; ask support for its result.',
    );
  });
});

describe('GET /v1/audit', () => {
  it('lists in the caller scope with a default limit of 50', async () => {
    fakeAudit.list.mockResolvedValue([]);
    await expect(controller.list({})).resolves.toEqual({ items: [] });
    expect(fakeAudit.list).toHaveBeenCalledWith(caller, { limit: 50 });
  });

  it('turns query strings into typed filters, and an empty value into "not given"', async () => {
    fakeAudit.list.mockResolvedValue([]);
    await controller.list({
      entityType: 'memo',
      entityId: '',
      from: '2025-07-01T00:00:00Z',
      to: '2025-08-01T00:00:00+05:45',
      afterId: '120',
      limit: '25',
    });
    expect(fakeAudit.list).toHaveBeenCalledWith(caller, {
      entityType: 'memo',
      from: new Date('2025-07-01T00:00:00Z'),
      to: new Date('2025-08-01T00:00:00+05:45'),
      afterId: '120',
      limit: 25,
    });
  });

  it('passes order=desc through, and leaves order out when it is not given', async () => {
    fakeAudit.list.mockResolvedValue([]);
    await controller.list({ entityType: 'memo', order: 'desc', limit: '50' });
    expect(fakeAudit.list).toHaveBeenCalledWith(caller, {
      entityType: 'memo',
      order: 'desc',
      limit: 50,
    });
    await controller.list({ order: '' });
    expect(fakeAudit.list).toHaveBeenLastCalledWith(caller, { limit: 50 });
  });

  it('answers 400 when a newest-first read matches too many events', async () => {
    fakeAudit.list.mockRejectedValue(new AuditNewestFirstTooLargeError());
    await expect(controller.list({ order: 'desc' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    { order: 'newest' },
    { order: 'DESC' },
    { order: 'desc', afterId: '120' },
    { limit: '0' },
    { limit: '501' },
    { limit: 'many' },
    { afterId: '-1' },
    { afterId: '12.5' },
    { afterId: '1'.repeat(19) },
    { from: 'yesterday' },
    { to: '2025-07-01' },
  ])('answers 400 for %j', async (query) => {
    await expect(controller.list(query)).rejects.toBeInstanceOf(BadRequestException);
    expect(fakeAudit.list).not.toHaveBeenCalled();
  });
});
