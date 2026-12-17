// The People audit reach on the audit read routes (P7, H04; tests K1 to K3). Fakes only: the reach loader is
// mocked, while the real People filter and the real AuditController run. A caller whose grants are all opens no
// transaction; a manager's direct report's rows survive list, detail and history while a stranger's are withheld,
// and the raw nextCursor of a fully withheld page is kept. Every service envelope keeps its approval types.
// Run: pnpm --filter @bos/api exec vitest run src/platform/audit/audit.people-reach.test.ts
import { type Permission, type Scope } from '@bos/contracts';
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import type { AuditController } from './audit.controller';
import { loadPeopleAuditReach } from './people-audit-reach';
import {
  auditEventFixture as event,
  auditFixtureId as id,
  createAuditControllerHarness,
  staffPrincipal as staff,
} from './test/audit-controller.fixture';

vi.mock('./people-audit-reach', () => ({ loadPeopleAuditReach: vi.fn() }));

const caller = { tenantId: id(1), organizationId: id(2) };

let principalNow: Principal | undefined;
vi.mock('../tenancy/request-context', () => ({
  ctx: () => ({ ...caller, correlationId: 'corr-k', ip: null, userAgent: null }),
  currentPrincipal: () => principalNow,
}));

function principalWith(grants: readonly [Permission, Scope][]): Principal {
  return staff([], { grants: new Map<Permission, Scope>(grants) });
}

const { fakeAudit, fakeDb, reset } = createAuditControllerHarness();
const loadReach = vi.mocked(loadPeopleAuditReach);
let controller: AuditController;

beforeEach(() => {
  controller = reset();
  principalNow = undefined;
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
