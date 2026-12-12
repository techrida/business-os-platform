// The People audit reach on the audit read routes (P7, H04; tests K1 to K3). Fakes only: the reach loader is
// mocked, while the real People filter and the real AuditController run. A caller whose grants are all opens no
// transaction; a manager's direct report's rows survive list, detail and history while a stranger's are withheld,
// and the raw nextCursor of a fully withheld page is kept. Every service envelope keeps its approval types.
// Run: pnpm --filter @bos/api exec vitest run src/platform/audit/audit.people-reach.test.ts
import {
  type AuditEventDto,
  AuditEventDtoSchema,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import { AuditController } from './audit.controller';
import type { AuditService } from './audit.service';
import { loadPeopleAuditReach } from './people-audit-reach';

vi.mock('./people-audit-reach', () => ({ loadPeopleAuditReach: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const caller = { tenantId: id(1), organizationId: id(2) };

let principalNow: Principal | undefined;
vi.mock('../tenancy/request-context', () => ({
  ctx: () => ({ ...caller, correlationId: 'corr-k', ip: null, userAgent: null }),
  currentPrincipal: () => principalNow,
}));

function staff(granted: readonly Permission[], over: Partial<Principal> = {}): Principal {
  return {
    userId: id(3),
    zitadelUserId: 'z-me',
    tenantId: id(1),
    organizationId: id(2),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: id(9),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((p) => [p, 'all'])),
    ...over,
  };
}

function principalWith(grants: readonly [Permission, Scope][]): Principal {
  return staff([], { grants: new Map<Permission, Scope>(grants) });
}

let seq = 0;
/** An event as AuditService returns it, with one present image (the `after` row). */
function event(entityType: string, after: Record<string, unknown> | null): AuditEventDto {
  seq += 1;
  const canonical = after === null ? null : JSON.stringify(after);
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: id(1),
    organizationId: id(2),
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: id(3),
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

const list = vi.fn();
/** GET v1/audit reads through listWithApprovalTypes; it wraps `list`, so the tests keep stubbing `list`. */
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
const loadReach = vi.mocked(loadPeopleAuditReach);
let controller: AuditController;

beforeEach(() => {
  vi.resetAllMocks();
  principalNow = undefined;
  fakeTx.execute.mockResolvedValue({ rows: [] });
  fakeDb.transaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx));
  controller = new AuditController(fakeAudit as unknown as AuditService, fakeDb as never);
});

const R = id(11);
const S = id(12);
const manager = () =>
  principalWith([
    ['audit.read', 'all'],
    ['employee.read', 'own'],
  ]);
const teamOfR = () => ({ ownEmployeeIds: new Set<string>(), teamEmployeeIds: new Set([R]) });
const assignmentOf = (employeeId: string) =>
  event('employee_manager_assignments', { employee_id: employeeId });

describe('K1 GET v1/audit opens no transaction for a caller whose grants are all', () => {
  it('reads the page without loading a reach', async () => {
    principalNow = staff(['audit.read', 'employee.read']);
    fakeAudit.list.mockResolvedValue([]);

    await expect(controller.list({})).resolves.toEqual({ items: [], nextCursor: null });

    expect(fakeDb.transaction).not.toHaveBeenCalled();
    expect(loadReach).not.toHaveBeenCalled();
  });
});

describe('K2 GET v1/audit keeps a direct report’s row for an own holder', () => {
  it('shows the report and withholds the stranger in the forward list', async () => {
    principalNow = manager();
    loadReach.mockResolvedValue(teamOfR());
    fakeAudit.list.mockResolvedValue([assignmentOf(R), assignmentOf(S)]);

    const page = await controller.list({});

    expect(page.items.map((e) => (e.after as { employee_id: string }).employee_id)).toEqual([R]);
    expect(page.nextCursor).toBeNull();
    expect(fakeDb.transaction).toHaveBeenCalledTimes(1);
    expect(loadReach).toHaveBeenCalledTimes(1);
  });

  it('keeps the raw nextCursor of a fully withheld newest-first page', async () => {
    principalNow = manager();
    loadReach.mockResolvedValue(teamOfR());
    fakeAudit.page.mockResolvedValue({
      items: [assignmentOf(S)],
      nextCursor: 'raw-next',
      approvalTypes: new Map(),
    });

    await expect(controller.list({ order: 'desc' })).resolves.toEqual({
      items: [],
      nextCursor: 'raw-next',
    });
    expect(fakeDb.transaction).toHaveBeenCalledTimes(1);
  });

  it('keeps the report in the newest-first page too', async () => {
    principalNow = manager();
    loadReach.mockResolvedValue(teamOfR());
    const report = assignmentOf(R);
    fakeAudit.page.mockResolvedValue({
      items: [report],
      nextCursor: null,
      approvalTypes: new Map(),
    });

    await expect(controller.list({ order: 'desc' })).resolves.toEqual({
      items: [report],
      nextCursor: null,
    });
  });
});

describe('K3 detail and history use the same reach', () => {
  it('resolves the report’s event, 404s the stranger’s, and shows the report in history', async () => {
    principalNow = manager();
    loadReach.mockResolvedValue(teamOfR());
    const report = assignmentOf(R);
    const stranger = assignmentOf(S);
    fakeAudit.getEvent.mockImplementation((_scope: unknown, eventId: string) => {
      if (eventId === '7') return { event: report, approvalTypes: new Map() };
      if (eventId === '8') return { event: stranger, approvalTypes: new Map() };
      return null;
    });

    await expect(controller.event('7')).resolves.toEqual(report);
    await expect(controller.event('8')).rejects.toBeInstanceOf(NotFoundException);

    fakeAudit.page.mockResolvedValue({
      items: [report],
      nextCursor: null,
      approvalTypes: new Map(),
    });
    await expect(
      controller.history({ entityType: 'employee_manager_assignments', entityId: report.entityId }),
    ).resolves.toEqual({ items: [report], nextCursor: null });
  });
});
