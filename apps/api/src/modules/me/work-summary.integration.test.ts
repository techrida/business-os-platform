// Integration test of the "My work" tasks and timesheets tiles and the manager's "My team" block (P7 unit H10, tests
// S1 to S8) on a real Postgres, with the services and the controller built by hand and the request context bound as
// the HTTP pipeline binds it. Real: migrations, bos_app queries, ReportingLineService, EmployeesService, the profile
// tile. Faked: the HTTP request (the request store is bound by hand) and ApprovalsService.inboxCount.
// Run: pnpm --filter @bos/api exec vitest run src/modules/me/work-summary.integration.test.ts
import 'reflect-metadata';

import { WorkSummaryDtoSchema, type Permission, type Scope } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException } from '@nestjs/common';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import type { ApprovalsService } from '../approvals/requests.service';
import { EmployeesCaller } from '../employees/employees.caller';
import { EmployeeProfileTileProvider } from '../employees/employees.my-work';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { StructureReadService } from '../employees/structure/structure-read.service';
import {
  pmPrincipalWithGrants,
  seedPmProject,
  type PmSeededProject,
} from '../pm/testing/pm.fixture';
import { WorkSummaryController } from './work-summary.controller';
import type { MyTeamAwaySource } from './work-summary.ports';
import { WorkSummaryService } from './work-summary.service';
import { TasksTileProvider, TimesheetsTileProvider } from './work-summary.tiles';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let project: PmSeededProject;
let me = '';
let other = '';
let managerId = '';
let report1 = '';
let report2 = '';
let loneId = '';
let employeesService: EmployeesService;
let caller: EmployeesCaller;
const inboxCount = vi.fn((): Promise<{ count: number }> => Promise.resolve({ count: 0 }));
const approvals = { inboxCount } as unknown as ApprovalsService;

const MY_GRANTS: [Permission, Scope][] = [
  ['employee.read', 'own'],
  ['pm.work_item.read', 'own'],
  ['timesheet.read', 'own'],
];

function principalOf(userId: string, grants: [Permission, Scope][] = MY_GRANTS): Principal {
  return pmPrincipalWithGrants(grants, { scope: project.scope, userId });
}

/** Runs `fn` as an HTTP request of `p` would: identity and principal bound in a fresh request store. */
function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('it-work-summary', () => {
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

async function exec(query: SQL): Promise<void> {
  await withTx(db, project.scope, systemActor('test'), (tx) => tx.execute(query));
}

async function insertId(query: SQL): Promise<string> {
  const result = await withTx(db, project.scope, systemActor('test'), (tx) =>
    tx.execute<{ id: string }>(query),
  );
  const [row] = result.rows;
  if (row === undefined) throw new Error('insert returned no id');
  return row.id;
}

async function insertEmployee(
  no: string,
  legalName: string,
  userId: string | null,
): Promise<string> {
  const { tenantId, organizationId } = project.scope;
  return insertId(sql`INSERT INTO app.employees
      (tenant_id, organization_id, employee_no, legal_name, employment_type, user_id, created_by)
    VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${no}, ${legalName}, 'permanent', ${userId}::uuid,
      ${project.pmUserId}::uuid) RETURNING id`);
}

async function reportsTo(employeeId: string, manager: string): Promise<void> {
  const { tenantId, organizationId } = project.scope;
  await exec(sql`INSERT INTO app.employee_manager_assignments
      (tenant_id, organization_id, employee_id, manager_employee_id, kind, effective_from, created_by)
    VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${employeeId}::uuid, ${manager}::uuid, 'functional',
      '2026-01-01', ${project.pmUserId}::uuid)`);
}

let nextSequence = 1;
async function insertWorkItem(
  group: keyof PmSeededProject['states'],
  assignee: string,
  options: { targetDate?: string; archived?: boolean } = {},
): Promise<void> {
  const { tenantId, organizationId } = project.scope;
  const sequence = nextSequence++;
  const id = await insertId(sql`INSERT INTO app.pm_work_items
      (tenant_id, organization_id, project_id, sequence_id, name, state_id, target_date, archived_at)
    VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${project.projectId}::uuid, ${sequence},
      ${`Item ${sequence}`}, ${project.states[group]}::uuid, ${options.targetDate ?? null},
      ${options.archived === true ? sql`now()` : null}) RETURNING id`);
  await exec(sql`INSERT INTO app.pm_work_item_assignees
      (tenant_id, organization_id, project_id, work_item_id, user_id)
    VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${project.projectId}::uuid, ${id}::uuid,
      ${assignee}::uuid)`);
}

/** A timesheet entry of `userId`, moved to `status` through the moves timesheet_entries_guard allows. */
async function insertEntry(
  userId: string,
  workDate: string,
  hours: string,
  status: 'draft' | 'submitted' | 'returned' | 'rejected',
): Promise<void> {
  const { tenantId, organizationId } = project.scope;
  const submitted = status !== 'draft';
  const id = await insertId(sql`INSERT INTO app.timesheet_entries
      (tenant_id, organization_id, user_id, project_id, work_date, unit, quantity, hours, billable, description,
       status, submitted_at)
    VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${userId}::uuid, ${project.projectId}::uuid, ${workDate},
      'hours', ${hours}, ${hours}, true, 'Build', ${submitted ? 'submitted' : 'draft'},
      ${submitted ? sql`now()` : null}) RETURNING id`);
  if (status === 'returned' || status === 'rejected')
    await exec(
      sql`UPDATE app.timesheet_entries SET status = ${status}, decision_reason = 'Fix the hours' WHERE id = ${id}::uuid`,
    );
}

function newSummary(): WorkSummaryService {
  return new WorkSummaryService(db, new ReportingLineService(), approvals);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  project = await seedPmProject(appPool, db);
  [me, other] = project.memberUserIds;

  caller = new EmployeesCaller();
  employeesService = new EmployeesService(
    db,
    caller,
    new AuditService(db),
    new StructureReadService(db, caller, new ReportingLineService()),
  );

  managerId = await insertEmployee('E-001', 'Manny Jer', me);
  report1 = await insertEmployee('E-002', 'Asha Report', null);
  report2 = await insertEmployee('E-003', 'Bina Report', null);
  loneId = await insertEmployee('E-004', 'Lone Worker', other);
  await reportsTo(report1, managerId);
  await reportsTo(report2, managerId);

  await insertWorkItem('started', me, { targetDate: '2026-12-01' });
  await insertWorkItem('unstarted', me);
  await insertWorkItem('completed', me);
  await insertWorkItem('started', other);
  await insertWorkItem('started', me, { archived: true });

  await insertEntry(me, '2026-12-06', '8.00', 'draft');
  await insertEntry(me, '2026-12-08', '4.50', 'returned');
  await insertEntry(me, '2026-12-07', '3.00', 'rejected');
  await insertEntry(me, '2026-12-05', '8.00', 'submitted');
});

beforeEach(() => {
  // 2026-12-09 11:45 in Kathmandu, a Wednesday. Only Date is faked, so pg's timers keep running.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T06:00:00Z'));
  inboxCount.mockReset();
  inboxCount.mockResolvedValue({ count: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('the tasks tile (P7, H10)', () => {
  it('the tasks tile counts my open assigned items and the overdue ones', async () => {
    const p = principalOf(me);
    const tile = await asCaller(p, () => new TasksTileProvider(db).summaryFor(p, null));
    expect(tile).toEqual({
      key: 'tasks',
      title: 'My tasks',
      headline: '2 open',
      lines: ['1 overdue'],
      links: [{ label: 'Open projects', href: '/projects' }],
    });
  });

  it('the tasks tile is hidden without pm.work_item.read and says Nothing open with none', async () => {
    const without = principalOf(me, [['timesheet.read', 'own']]);
    expect(
      await asCaller(without, () => new TasksTileProvider(db).summaryFor(without, null)),
    ).toBeNull();
    const nobody = principalOf(project.outsiderUserId);
    const tile = await asCaller(nobody, () => new TasksTileProvider(db).summaryFor(nobody, null));
    expect(tile?.headline).toBe('Nothing open');
    expect(tile?.lines).toEqual([]);
  });
});

describe('the timesheets tile (P7, H10)', () => {
  it("the timesheets tile sums this week's hours and counts drafts and returned entries", async () => {
    const p = principalOf(me);
    const tile = await asCaller(p, () => new TimesheetsTileProvider(db).summaryFor(p, null));
    expect(tile).toEqual({
      key: 'timesheets',
      title: 'Timesheets',
      headline: '12.5 hours this week',
      lines: ['1 not submitted', '1 returned to you'],
      links: [{ label: 'Open timesheets', href: '/timesheets' }],
    });
  });
});

describe('the team block (P7, H10)', () => {
  it('the team block is null for a person with no direct report or no employee row', async () => {
    const p = principalOf(other);
    const summary = newSummary();
    expect(await asCaller(p, () => summary.teamFor(p, null))).toBeNull();
    expect(await asCaller(p, () => summary.teamFor(p, loneId))).toBeNull();
    expect(inboxCount).not.toHaveBeenCalled();
  });

  it('a manager gets the team block with approvals waiting', async () => {
    inboxCount.mockResolvedValue({ count: 3 });
    const p = principalOf(me);
    const summary = newSummary();
    expect(await asCaller(p, () => summary.teamFor(p, managerId))).toEqual({
      awayToday: [],
      approvalsWaiting: 3,
    });
  });

  it('an inbox refusal counts as zero', async () => {
    inboxCount.mockRejectedValue(new ForbiddenException({ code: 'forbidden' }));
    const p = principalOf(me);
    const summary = newSummary();
    expect(await asCaller(p, () => summary.teamFor(p, managerId))).toEqual({
      awayToday: [],
      approvalsWaiting: 0,
    });
  });

  it('away sources name only direct reports, first label wins, sorted by name', async () => {
    const summary = newSummary();
    const source = (
      key: string,
      rows: { employeeId: string; label: string }[],
    ): MyTeamAwaySource => ({
      key,
      awayOn: () => Promise.resolve(rows),
    });
    // Registered out of key order: sources run sorted by key, so `a` labels first.
    summary.registerAwaySource(
      source('b', [
        { employeeId: report2, label: 'Absent' },
        { employeeId: report1, label: 'Absent' },
      ]),
    );
    summary.registerAwaySource({
      key: 'c',
      awayOn: () => Promise.reject(new Error('source down')),
    });
    summary.registerAwaySource(
      source('a', [
        { employeeId: report1, label: 'On leave' },
        { employeeId: loneId, label: 'On leave' },
      ]),
    );
    expect(() => summary.registerAwaySource(source('a', []))).toThrow(
      'team away source already registered: a',
    );
    const p = principalOf(me);
    const team = await asCaller(p, () => summary.teamFor(p, managerId));
    expect(team?.awayToday).toEqual([
      {
        employee: { id: report1, employeeNo: 'E-002', displayName: 'Asha Report', userId: null },
        label: 'On leave',
      },
      {
        employee: { id: report2, employeeNo: 'E-003', displayName: 'Bina Report', userId: null },
        label: 'Absent',
      },
    ]);
  });
});

describe('the team block rechecks its inputs (P7, H10 review)', () => {
  it("the team block is null when the employee id is not the caller's own live record", async () => {
    inboxCount.mockResolvedValue({ count: 3 });
    const p = principalOf(other);
    const summary = newSummary();
    expect(await asCaller(p, () => summary.teamFor(p, managerId))).toBeNull();
    expect(inboxCount).not.toHaveBeenCalled();
  });

  it('a source whose statement fails does not stop the next source', async () => {
    const summary = newSummary();
    summary.registerAwaySource({
      key: 'a',
      awayOn: async (tx) => {
        await tx.execute(sql`SELECT 1 / 0`);
        return [];
      },
    });
    summary.registerAwaySource({
      key: 'b',
      awayOn: () => Promise.resolve([{ employeeId: report2, label: 'Absent' }]),
    });
    const p = principalOf(me);
    const team = await asCaller(p, () => summary.teamFor(p, managerId));
    expect(team?.awayToday.map((row) => [row.employee.id, row.label])).toEqual([
      [report2, 'Absent'],
    ]);
  });
});

describe('the work summary route (P7, H10)', () => {
  it('the controller returns tiles in order and the team block', async () => {
    inboxCount.mockResolvedValue({ count: 1 });
    const summary = newSummary();
    summary.registerProvider(new TimesheetsTileProvider(db));
    summary.registerProvider(new TasksTileProvider(db));
    summary.registerProvider(new EmployeeProfileTileProvider(db, caller, employeesService));
    const controller = new WorkSummaryController(db, summary, employeesService);
    const body = await asCaller(principalOf(me), () => controller.get());
    expect(body.employeeId).toBe(managerId);
    expect(body.tiles.map((t) => t.key)).toEqual(['profile', 'tasks', 'timesheets']);
    expect(body.team).toEqual({ awayToday: [], approvalsWaiting: 1 });
    expect(WorkSummaryDtoSchema.safeParse(body).success).toBe(true);
  });
});
