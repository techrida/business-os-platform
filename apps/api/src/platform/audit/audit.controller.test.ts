// Unit tests for AuditController (fakes, no database, no request).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/audit.controller.test.ts
//
// The controller's job is validation and scope: a malformed query is a 400 before the service is touched, and
// the tenant always comes from ctx(), never from the query string. The SQL side is covered by
// audit.service.test.ts.
import {
  type AuditEventDto,
  AuditEventDtoSchema,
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
import { type AuditService, AuditVerifyTooSlowError, encodeAuditCursor } from './audit.service';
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
    await expect(controller.list({})).resolves.toEqual({ items: [], nextCursor: null });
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
    fakeAudit.page.mockResolvedValue({ items: [], nextCursor: null, approvalTypes: new Map() });
    await controller.list({ entityType: 'memo', order: 'desc', limit: '50' });
    expect(fakeAudit.page).toHaveBeenCalledWith(caller, { entityType: 'memo', limit: 50 });
    expect(fakeAudit.list).not.toHaveBeenCalled();
    await controller.list({ order: '' });
    expect(fakeAudit.list).toHaveBeenLastCalledWith(caller, { limit: 50 });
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

describe('GET /v1/audit: actorId, action and an opaque cursor', () => {
  it('pages newest first through page() with the decoded cursor, and passes nextCursor through', async () => {
    fakeAudit.page.mockResolvedValue({ items: [], nextCursor: 'next-1', approvalTypes: new Map() });
    await expect(
      controller.list({
        actorId: 'u-1',
        action: 'memo.submitted',
        order: 'desc',
        cursor: encodeAuditCursor('120'),
        limit: '10',
      }),
    ).resolves.toEqual({ items: [], nextCursor: 'next-1' });
    expect(fakeAudit.page).toHaveBeenCalledWith(caller, {
      actorId: 'u-1',
      action: 'memo.submitted',
      beforeId: '120',
      limit: 10,
    });
  });

  it('keeps the cursor when every row of the page is withheld', async () => {
    fakeAudit.page.mockResolvedValue({
      items: [event(PEOPLE_TYPE)],
      nextCursor: 'next-2',
      approvalTypes: new Map(),
    });
    await expect(controller.list({ order: 'desc' })).resolves.toEqual({
      items: [],
      nextCursor: 'next-2',
    });
  });

  it('reads forward through list() without an order, and answers nextCursor null', async () => {
    fakeAudit.list.mockResolvedValue([]);
    await expect(controller.list({ actorId: 'u-1' })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(fakeAudit.list).toHaveBeenCalledWith(caller, { actorId: 'u-1', limit: 50 });
  });

  it.each([
    // The cursor of id 120 as encodeAuditCursor makes it, written out: it.each rows are built at load time.
    { cursor: 'YTE6MTIw' },
    { order: 'asc', cursor: 'YTE6MTIw' },
    { order: 'desc', cursor: 'not-a-cursor' },
    { order: 'desc', cursor: 'a'.repeat(41) },
    { actorId: 'x'.repeat(201) },
    { action: 'x'.repeat(201) },
  ])('answers 400 for %j, before touching the service', async (query) => {
    await expect(controller.list(query)).rejects.toBeInstanceOf(BadRequestException);
    expect(fakeAudit.list).not.toHaveBeenCalled();
    expect(fakeAudit.page).not.toHaveBeenCalled();
  });
});

describe('GET /v1/audit/events/:id: 400 for a bad id, 404 when missing or withheld', () => {
  it.each(['abc', '1'.repeat(19)])(
    'answers 400 for %j, before touching the service',
    async (id) => {
      await expect(controller.event(id)).rejects.toBeInstanceOf(BadRequestException);
      expect(fakeAudit.getEvent).not.toHaveBeenCalled();
    },
  );

  it('answers 404 when the event is missing or withheld, and returns a visible one', async () => {
    fakeAudit.getEvent.mockResolvedValue(null);
    await expect(controller.event('7')).rejects.toBeInstanceOf(NotFoundException);
    expect(fakeAudit.getEvent).toHaveBeenCalledWith(caller, '7');

    fakeAudit.getEvent.mockResolvedValue({ event: event(PEOPLE_TYPE), approvalTypes: new Map() });
    await expect(controller.event('7')).rejects.toBeInstanceOf(NotFoundException);

    const memo = event('memo');
    fakeAudit.getEvent.mockResolvedValue({ event: memo, approvalTypes: new Map() });
    await expect(controller.event('7')).resolves.toEqual(memo);
  });
});

describe('GET /v1/audit/history: newest first, default 25, record required, cursor passed through', () => {
  it('reads one record through page() with a default limit of 25', async () => {
    fakeAudit.page.mockResolvedValue({ items: [], nextCursor: null, approvalTypes: new Map() });
    await expect(controller.history({ entityType: 'memo', entityId: 'm1' })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(fakeAudit.page).toHaveBeenLastCalledWith(caller, {
      entityType: 'memo',
      entityId: 'm1',
      limit: 25,
    });
  });

  it('passes the decoded cursor as beforeId, and treats an empty cursor as not given', async () => {
    fakeAudit.page.mockResolvedValue({ items: [], nextCursor: null, approvalTypes: new Map() });
    await controller.history({
      entityType: 'memo',
      entityId: 'm1',
      cursor: encodeAuditCursor('50'),
    });
    expect(fakeAudit.page).toHaveBeenLastCalledWith(caller, {
      entityType: 'memo',
      entityId: 'm1',
      limit: 25,
      beforeId: '50',
    });
    await controller.history({ entityType: 'memo', entityId: 'm1', cursor: '' });
    expect(fakeAudit.page).toHaveBeenLastCalledWith(caller, {
      entityType: 'memo',
      entityId: 'm1',
      limit: 25,
    });
  });

  it.each([
    { entityType: 'memo' },
    { entityType: 'memo', entityId: 'm1', limit: '101' },
    { entityType: 'memo', entityId: 'm1', cursor: 'not-a-cursor' },
  ])('answers 400 for %j, before touching the service', async (query) => {
    await expect(controller.history(query)).rejects.toBeInstanceOf(BadRequestException);
    expect(fakeAudit.page).not.toHaveBeenCalled();
  });
});

describe('POST /v1/audit/exports: one lazy transaction, CSV headers, truncated flag', () => {
  const res = { set: vi.fn() };

  function exportWrites(truncated: boolean) {
    fakeAudit.exportCsv.mockImplementation(
      (
        _tx: unknown,
        _scope: unknown,
        _request: unknown,
        _p: unknown,
        write: (c: string) => void,
      ) => {
        write('a,');
        write('b\r\n');
        return Promise.resolve({ exportId: 'x', rowCount: 1, truncated });
      },
    );
  }

  it('answers the CSV the service wrote, after one transaction, with the download headers', async () => {
    principalNow = staff(['audit.export']);
    exportWrites(false);
    await expect(controller.export({ action: 'memo.submitted' }, res as never)).resolves.toBe(
      'a,b\r\n',
    );
    expect(fakeDb.transaction).toHaveBeenCalledTimes(1);
    expect(fakeAudit.exportCsv).toHaveBeenCalledWith(
      fakeTx,
      caller,
      { action: 'memo.submitted' },
      principalNow,
      expect.any(Function),
    );
    expect(res.set).toHaveBeenCalledWith({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="audit-log.csv"',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    expect(res.set).not.toHaveBeenCalledWith('X-BOS-Export-Truncated', expect.anything());
  });

  it('sets X-BOS-Export-Truncated when the export was cut at the cap', async () => {
    principalNow = staff(['audit.export']);
    exportWrites(true);
    await controller.export({}, res as never);
    expect(res.set).toHaveBeenCalledWith('X-BOS-Export-Truncated', 'true');
  });

  it('answers 400 for an instant without an offset', async () => {
    principalNow = staff(['audit.export']);
    await expect(controller.export({ from: 'yesterday' }, res as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fakeAudit.exportCsv).not.toHaveBeenCalled();
  });
});

describe('the three read routes filter with the approval types read with their rows', () => {
  const R1 = '00000000-0000-4000-8000-000000000011';
  const step = (): AuditEventDto => ({ ...event('approval_steps'), after: { request_id: R1 } });

  it('shows an approval step whose request type is known and allowed, on list, history and detail', async () => {
    principalNow = staff(['audit.read']);
    const s = step();
    const approvalTypes = new Map([[R1, 'quotation']]);
    fakeAudit.page.mockResolvedValue({ items: [s], nextCursor: null, approvalTypes });
    await expect(controller.list({ order: 'desc' })).resolves.toEqual({
      items: [s],
      nextCursor: null,
    });
    await expect(
      controller.history({ entityType: 'approval_steps', entityId: 's1' }),
    ).resolves.toEqual({ items: [s], nextCursor: null });
    fakeAudit.getEvent.mockResolvedValue({ event: s, approvalTypes });
    await expect(controller.event('7')).resolves.toEqual(s);
  });

  it('withholds the step when the service read no type for its request', async () => {
    principalNow = staff(['audit.read']);
    const s = step();
    fakeAudit.page.mockResolvedValue({ items: [s], nextCursor: null, approvalTypes: new Map() });
    await expect(controller.list({ order: 'desc' })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    fakeAudit.getEvent.mockResolvedValue({ event: s, approvalTypes: new Map() });
    await expect(controller.event('7')).rejects.toBeInstanceOf(NotFoundException);
  });
});
