import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';
import {
  createStaffUser,
  employeeManagerAssignments,
  leaveRequests,
  pmStates,
  pmWorkItemAssignees,
  pmWorkItems,
  projectTeamMembers,
} from '@bos/db';
import { createTestDatabase } from '@bos/db/testing';
import { bsMonthOfDay, bsMonthRange, kathmanduDateString } from '@bos/locale';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { createProjectsFixture, type ProjectsFixture } from '../../projects/test/projects.fixture';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import { LeaveConflictsService } from './leave-conflicts';
import { LeaveTeamCalendarService } from './team-calendar.service';
import {
  HR,
  createLeaveWorld,
  insertEmployee,
  seedDefaultTypes,
  typeIdOf,
  type LeaveWorld,
} from '../test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const fixedClock = () => new Date('2026-12-07T06:00:00Z');
const heldMonth = bsMonthOfDay(kathmanduDateString(fixedClock()));
const MONTH = `${heldMonth.bsYear}-${String(heldMonth.bsMonth).padStart(2, '0')}`;
const MONTH_RANGE = bsMonthRange(heldMonth.bsYear, heldMonth.bsMonth);

async function openWorld(): Promise<LeaveWorld<Pool>> {
  const testDb = await createTestDatabase();
  const appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  const seedPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  return createLeaveWorld({
    testDb,
    appPool,
    seedPool,
    db: drizzle({ client: appPool }),
    seedDb: drizzle({ client: seedPool }),
  });
}

function plusDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

let world: LeaveWorld<Pool>;
let projectFixture: ProjectsFixture;
let service: LeaveTeamCalendarService;
let managerEmployeeId = '';
let e1: { id: string; userId: string };
let e2: { id: string; userId: string };
let e3: { id: string; userId: string };
let e4: { id: string; userId: null };
let e5: { id: string; userId: string };
let annualTypeId = '';
let sickTypeId = '';

async function addRequest(
  employeeId: string,
  filedBy: string,
  status: typeof leaveRequests.$inferInsert.status,
  startDate: string,
  endDate = startDate,
  leaveTypeId = annualTypeId,
): Promise<string> {
  const id = randomUUID();
  await withTx(world.seedDb, world.scopeA1, systemActor('h13-test'), (tx) =>
    tx.insert(leaveRequests).values({
      ...world.scopeA1,
      id,
      number: `LV-H13-${id}`,
      employeeId,
      leaveTypeId,
      startDate,
      endDate,
      daysCounted: '1.00',
      status,
      filedBy,
    }),
  );
  return id;
}

async function seedReportingLine(): Promise<void> {
  const manager = await insertEmployee(world, world.scopeA1, {
    employeeNo: 'H13-M',
    legalName: 'Manny Jer',
    userId: world.userU1,
    status: 'active',
    joinDate: '2020-01-01',
  });
  managerEmployeeId = manager.id;

  const u1 = (await createStaffUser(world.seedPool, { ...world.scopeA1, idpOrgId: world.idpOrgId }))
    .userId;
  const u3 = (await createStaffUser(world.seedPool, { ...world.scopeA1, idpOrgId: world.idpOrgId }))
    .userId;
  const ux = (await createStaffUser(world.seedPool, { ...world.scopeA1, idpOrgId: world.idpOrgId }))
    .userId;

  const [anita, tim, dave, noLogin, exited] = await Promise.all([
    insertEmployee(world, world.scopeA1, {
      employeeNo: 'H13-E1',
      legalName: 'Anita Break',
      userId: u1,
      status: 'active',
      joinDate: '2020-01-01',
    }),
    insertEmployee(world, world.scopeA1, {
      employeeNo: 'H13-E2',
      legalName: 'Tim Sheet',
      userId: projectFixture.users.pm,
      status: 'active',
      joinDate: '2020-01-01',
    }),
    insertEmployee(world, world.scopeA1, {
      employeeNo: 'H13-E3',
      legalName: 'Dave Report',
      userId: u3,
      status: 'active',
      joinDate: '2020-01-01',
    }),
    insertEmployee(world, world.scopeA1, {
      employeeNo: 'H13-E4',
      legalName: 'Zed No Login',
      userId: null,
      status: 'active',
      joinDate: '2020-01-01',
    }),
    insertEmployee(world, world.scopeA1, {
      employeeNo: 'H13-E5',
      legalName: 'Exited Report',
      userId: ux,
      status: 'exited',
      exitDate: '2025-01-01',
      exitReason: 'left_company',
      joinDate: '2020-01-01',
    }),
  ]);
  e1 = { id: anita.id, userId: u1 };
  e2 = { id: tim.id, userId: projectFixture.users.pm };
  e3 = { id: dave.id, userId: u3 };
  e4 = { id: noLogin.id, userId: null };
  e5 = { id: exited.id, userId: ux };

  await withTx(world.seedDb, world.scopeA1, systemActor('h13-test'), (tx) =>
    tx.insert(employeeManagerAssignments).values([
      ...[e1.id, e2.id, e4.id, e5.id].map((employeeId) => ({
        ...world.scopeA1,
        employeeId,
        managerEmployeeId,
        kind: 'functional' as const,
        effectiveFrom: '2020-01-01',
        createdBy: world.userU1,
      })),
      {
        ...world.scopeA1,
        employeeId: e3.id,
        managerEmployeeId: e1.id,
        kind: 'functional' as const,
        effectiveFrom: '2020-01-01',
        createdBy: world.userU1,
      },
    ]),
  );
}

beforeAll(async () => {
  world = await openWorld();
  projectFixture = await createProjectsFixture(
    { db: world.db as never, ownerPool: world.seedPool },
    { ...world.scopeA1, idpOrgId: world.idpOrgId },
  );
  await seedDefaultTypes(world, world.scopeA1);
  annualTypeId = await typeIdOf(world, world.scopeA1, 'annual');
  sickTypeId = await typeIdOf(world, world.scopeA1, 'sick');
  await seedReportingLine();
  service = new LeaveTeamCalendarService(
    world.db as never,
    world.caller as never,
    world.employeesSvc,
    new ReportingLineService(),
    new WorkCalendarService(world.db as never, world.caller as never),
    new LeaveConflictsService(),
    fixedClock,
  );
});

afterAll(async () => {
  await world?.close();
});

describe('LeaveTeamCalendarService (H13)', () => {
  it('W1 only direct reports appear, with or without leave', async () => {
    world.current.userId = world.userU1;
    world.current.grants = new Map([['leave.read', 'own']]);

    const result = await service.month({ month: MONTH });
    expect(result.days).toHaveLength(
      Math.round(
        (Date.parse(`${MONTH_RANGE.end}T00:00:00Z`) -
          Date.parse(`${MONTH_RANGE.start}T00:00:00Z`)) /
          86_400_000,
      ) + 1,
    );
    expect(result.rows.map((row) => row.employee.displayName)).toEqual([
      'Anita Break',
      'Tim Sheet',
      'Zed No Login',
    ]);
    expect(result.rows.find((row) => row.employee.id === e2.id)?.entries).toEqual([]);
    expect(result.rows.find((row) => row.employee.id === e4.id)?.entries).toEqual([]);
    expect(result.rows.map((row) => row.employee.id)).not.toContain(e3.id);
    expect(result.rows.map((row) => row.employee.id)).not.toContain(e5.id);
  });

  it('W2 live requests in the month show; other statuses and outside dates do not', async () => {
    world.current.userId = world.userU1;
    world.current.grants = new Map([['leave.read', 'own']]);
    const hiddenStatuses = ['draft', 'returned', 'rejected', 'cancelled'] as const;
    for (const status of hiddenStatuses) {
      await addRequest(e1.id, e1.userId, status, MONTH_RANGE.start);
    }
    const liveStatuses = ['submitted', 'manager_approved', 'approved', 'cancel_requested'] as const;
    for (const [index, status] of liveStatuses.entries()) {
      await addRequest(e1.id, e1.userId, status, plusDays(MONTH_RANGE.start, index + 1));
    }
    const crossing = await addRequest(
      e1.id,
      e1.userId,
      'approved',
      plusDays(MONTH_RANGE.start, -3),
      MONTH_RANGE.start,
    );
    await addRequest(e1.id, e1.userId, 'approved', plusDays(MONTH_RANGE.end, 1));

    const result = await service.month({ month: MONTH });
    const entries = result.rows.find((row) => row.employee.id === e1.id)?.entries ?? [];
    expect(entries.map((entry) => entry.status)).toEqual([
      'approved',
      'submitted',
      'manager_approved',
      'approved',
      'cancel_requested',
    ]);
    expect(entries[0]?.requestId).toBe(crossing);
    expect(entries.some((entry) => hiddenStatuses.includes(entry.status as never))).toBe(false);
  });

  it('W3 private type labels are masked unless the caller has all-scope access', async () => {
    await addRequest(
      e1.id,
      e1.userId,
      'approved',
      plusDays(MONTH_RANGE.start, 18),
      undefined,
      sickTypeId,
    );
    await addRequest(e1.id, e1.userId, 'approved', plusDays(MONTH_RANGE.start, 19));

    world.current.userId = world.userU1;
    world.current.grants = new Map([
      ['leave.read', 'own'],
      ['leave.sensitive.read', 'own'],
    ]);
    let result = await service.month({ month: MONTH });
    let entries = result.rows.find((row) => row.employee.id === e1.id)?.entries ?? [];
    expect(entries.find((entry) => entry.label === 'Leave')).toBeDefined();
    expect(entries.some((entry) => entry.label === 'Sick leave')).toBe(false);
    expect(entries.some((entry) => entry.label === 'Annual leave')).toBe(true);

    world.current.grants = new Map([
      ['leave.read', 'own'],
      ['leave.sensitive.read', 'all'],
    ]);
    result = await service.month({ month: MONTH });
    entries = result.rows.find((row) => row.employee.id === e1.id)?.entries ?? [];
    expect(entries.some((entry) => entry.label === 'Sick leave')).toBe(true);
  });

  it('W4 a caller with no employee row or no reports gets no rows', async () => {
    world.current.grants = new Map([['leave.read', 'own']]);
    world.current.userId = e3.userId;
    expect((await service.month({ month: MONTH })).rows).toEqual([]);

    const noEmployee = (
      await createStaffUser(world.seedPool, {
        ...world.scopeA1,
        idpOrgId: world.idpOrgId,
      })
    ).userId;
    world.current.userId = noEmployee;
    expect((await service.month({ month: MONTH })).rows).toEqual([]);

    world.current.userId = e2.userId;
    world.current.grants = new Map([['leave.read', 'all']]);
    expect((await service.month({ month: MONTH })).rows).toEqual([]);
  });

  it('W5 conflicts come from open work items and active managed projects', async () => {
    const dueDate = plusDays(MONTH_RANGE.start, 10);
    const e1Request = await addRequest(
      e1.id,
      e1.userId,
      'approved',
      plusDays(dueDate, -1),
      plusDays(dueDate, 1),
    );
    const e2Request = await addRequest(
      e2.id,
      e2.userId,
      'approved',
      plusDays(dueDate, -1),
      plusDays(dueDate, 1),
    );
    const e4Request = await addRequest(
      e4.id,
      world.userU1,
      'approved',
      plusDays(dueDate, -1),
      plusDays(dueDate, 1),
    );
    await addRequest(
      managerEmployeeId,
      world.userU1,
      'approved',
      plusDays(dueDate, -1),
      plusDays(dueDate, 1),
    );

    const p1Seed = await projectFixture.seedProject('active', { pm: 'otherPm' });
    const p2Seed = await projectFixture.seedProject('on_hold', { pm: 'pm' });
    const p3Seed = await projectFixture.seedProject('active', { pm: 'pm' });
    const p1 = p1Seed.projectId;
    const p3 = p3Seed.projectId;
    const p1Row = await projectFixture.readProject(p1);
    const p3Row = await projectFixture.readProject(p3);
    expect(p2Seed.projectId).not.toBe(p3);
    const openState = randomUUID();
    const doneState = randomUUID();
    await withTx(world.seedDb, world.scopeA1, systemActor('h13-test'), async (tx) => {
      await tx.insert(projectTeamMembers).values({
        ...world.scopeA1,
        projectId: p1,
        userId: e1.userId,
        projectRole: 'Engineer',
      });
      await tx.insert(pmStates).values([
        {
          ...world.scopeA1,
          id: openState,
          projectId: p1,
          group: 'started',
          name: 'H13 In progress',
          color: '#335577',
        },
        {
          ...world.scopeA1,
          id: doneState,
          projectId: p1,
          group: 'completed',
          name: 'H13 Done',
          color: '#335577',
        },
      ]);
      const workItems = [
        { id: randomUUID(), name: 'Commission pump', stateId: openState, targetDate: dueDate },
        { id: randomUUID(), name: 'Done task', stateId: doneState, targetDate: dueDate },
        {
          id: randomUUID(),
          name: 'Archived task',
          stateId: openState,
          targetDate: dueDate,
          archivedAt: new Date(),
        },
        {
          id: randomUUID(),
          name: 'Outside task',
          stateId: openState,
          targetDate: plusDays(MONTH_RANGE.end, 5),
        },
      ];
      for (const [index, item] of workItems.entries()) {
        await tx.insert(pmWorkItems).values({
          ...world.scopeA1,
          id: item.id,
          projectId: p1,
          stateId: item.stateId,
          sequenceId: index + 1,
          name: item.name,
          targetDate: item.targetDate,
          archivedAt: item.archivedAt,
        });
        await tx.insert(pmWorkItemAssignees).values({
          ...world.scopeA1,
          projectId: p1,
          workItemId: item.id,
          userId: e1.userId,
        });
      }
    });

    world.current.userId = world.userU1;
    world.current.grants = new Map([['leave.read', 'own']]);
    const result = await service.month({ month: MONTH });
    const entries = result.rows.flatMap((row) => row.entries);
    expect(entries.find((entry) => entry.requestId === e1Request)?.conflicts).toEqual([
      {
        kind: 'work_item_due',
        projectId: p1,
        projectName: p1Row.name,
        date: dueDate,
        detail: `Commission pump is due on ${dueDate}`,
      },
    ]);
    expect(entries.find((entry) => entry.requestId === e2Request)?.conflicts).toEqual([
      {
        kind: 'project_manager_away',
        projectId: p3,
        projectName: p3Row.name,
        date: null,
        detail: `Project manager of ${p3Row.code} ${p3Row.name}`,
      },
    ]);
    expect(entries.find((entry) => entry.requestId === e4Request)?.conflicts).toEqual([]);
  });

  it('W7 an out of range BS year is a 400', async () => {
    await expect(service.month({ month: '1999-01' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.month({ month: '1999-01' })).rejects.toMatchObject({
      response: { message: 'Dates must fall between BS 2000 and BS 2090' },
    });
  });
});
