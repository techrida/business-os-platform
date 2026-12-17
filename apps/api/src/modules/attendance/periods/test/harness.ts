// The integration world of H22 (attendance corrections and period lock): A1 and A2, the nine users and their
// employees, real Postgres (RLS), real H20 day services, H02/H03 employees and reporting line, the approvals engine
// with both H22 workflows published, documents with the correction owner policy, and the period/correction services.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type AccessScope,
  type Permission,
  type RoleKey,
} from '@bos/contracts';
import {
  createDb,
  createStaffUser,
  createTenantWithEntity,
  employeeManagerAssignments,
  employees,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase } from '@bos/db/testing';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { ForbiddenException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import { can } from '../../../../platform/authz/can';
import type { Principal } from '../../../../platform/authz/principal';
import { RoleCache } from '../../../../platform/authz/role-cache';
import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../../platform/db/tx';
import type { AuthzPort } from '../../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../../platform/documents/storage.adapter';
import { buildLink, renderEmail } from '../../../../platform/notify/templates';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import {
  ATTENDANCE_CORRECTION_DOCUMENT_TYPE,
  ATTENDANCE_CORRECTION_WORKFLOW_SPEC,
  PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE,
  PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC,
} from '../../../access-settings/access-catalogue';
import { ApprovalsAdminService } from '../../../approvals/admin.service';
import type { ApprovalEmailTemplate } from '../../../approvals/ports';
import { ApprovalsService } from '../../../approvals/requests.service';
import { EmployeesService } from '../../../employees/employees.service';
import { ReportingLineService } from '../../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../../employees/structure/structure-read.service';
import { LeaveRequestsReadService } from '../../../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../../../work-calendar/work-calendar.service';
import {
  AttendanceDayInputsService,
  devicePunchSource,
  webCheckinSource,
} from '../../days/attendance-day-inputs';
import { AttendanceDaysReadService } from '../../days/attendance-days-read.service';
import { AttendanceDaysService } from '../../days/attendance-days.service';
import { ShiftsService } from '../../shifts/shifts.service';
import { AttendanceCorrectionOwnerPolicy } from '../../corrections/attendance-correction-document.policy';
import { AttendanceCorrectionSubject } from '../../corrections/attendance-correction.subject';
import { correctionPunchSource } from '../../corrections/correction-punch.source';
import { AttendanceCorrectionsService } from '../../corrections/corrections.service';
import '../../days/attendance-days.reach';
import '../../corrections/corrections.reach';
import { PeriodReopenSubject } from '../period-reopen.subject';
import { AttendancePeriodsAdminService } from '../periods-admin.service';
import { AttendancePeriodsService } from '../periods.service';
import {
  asSecondPerson,
  SKIP_LIVE_PUBLISHER_CHECK,
} from '../../../../../test/support/second-person';

type Drizzle = (options: { client: never }) => Db;
type Grants = Principal['grants'];

/** 11:45 in Kathmandu on Monday 2026-12-07. */
const clock = (): Date => new Date('2026-12-07T06:00:00Z');

export const TODAY = '2026-12-07';
export const PAST = '2026-11-02';
export const PM = bsMonthOfDay(PAST);
export const PR = bsMonthRange(PM.bsYear, PM.bsMonth);
export const T = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:45`;

const WORKSPACE_URL = 'http://workspace.test';
const PDF_LINK_SECRET = '0123456789abcdef'.repeat(4);
const USER_KEYS = ['U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7', 'U8', 'U9'] as const;
type UserKey = (typeof USER_KEYS)[number];

export interface PeriodWorld {
  db: Db;
  ownerDb: Db;
  ownerPool: DbHandle['pool'];
  scopeA1: TxScope;
  users: Record<UserKey, string>;
  employees: { E1: string; M1: string; E5: string };
  names: Record<UserKey, string>;
  roles: Partial<Record<RoleKey, string[]>>;
  as: (userId: string) => void;
  caller: {
    current: () => { scope: TxScope; actor: Actor; principal: Principal };
  };
  clock: () => Date;
  approvals: ApprovalsService;
  documents: DocumentsService;
  inputs: AttendanceDayInputsService;
  days: AttendanceDaysService;
  daysRead: AttendanceDaysReadService;
  periods: AttendancePeriodsService;
  periodsAdmin: AttendancePeriodsAdminService;
  corrections: AttendanceCorrectionsService;
  reopenSubject: PeriodReopenSubject;
  policy: AttendanceCorrectionOwnerPolicy;
  close: () => Promise<void>;
}

export type CorrectionInput = Parameters<PeriodWorld['corrections']['create']>[0];

export function draftCorrectionInput(over: Partial<CorrectionInput> = {}): CorrectionInput {
  return {
    workDate: PAST,
    kind: 'missed_punch',
    requestedIn: T(PAST, '09:15'),
    reason: 'Forgot to punch in',
    ...over,
  };
}

export async function requestVersion(world: PeriodWorld, requestId: string): Promise<number> {
  const { rows } = await world.ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  return rows[0]!.version;
}

export async function actOnRequest(
  world: PeriodWorld,
  userId: string,
  requestId: string,
  action: 'approve' | 'return' | 'reject',
  comment?: string,
): Promise<void> {
  const expectedVersion = await requestVersion(world, requestId);
  world.as(userId);
  await world.approvals.act(
    requestId,
    {
      action,
      expectedVersion,
      ...(comment === undefined ? {} : { comment }),
    },
    randomUUID(),
  );
}

export async function approveRequest(
  world: PeriodWorld,
  userId: string,
  requestId: string,
): Promise<void> {
  await actOnRequest(world, userId, requestId, 'approve');
}

export async function lockPeriod(world: PeriodWorld, bsYear: number, bsMonth: number) {
  world.as(world.users.U3);
  const actor = world.caller.current().actor;
  const upsertPeriod = (tx: Parameters<PeriodWorld['periods']['ensurePeriod']>[0]) =>
    world.periods.ensurePeriod(tx, world.scopeA1, bsYear, bsMonth);
  const ref = await withTx(world.db, world.scopeA1, actor, (tx) => upsertPeriod(tx));
  return await world.periodsAdmin.lock(ref.id, { expectedVersion: 1 });
}

class MemoryLinkStore implements LinkStore {
  claim(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

function grantsFor(role: RoleKey, extra: Partial<Record<Permission, AccessScope>> = {}): Grants {
  const grants = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<
    Permission,
    AccessScope
  >;
  for (const [permission, scope] of Object.entries(extra) as [Permission, AccessScope][]) {
    grants.set(permission, scope);
  }
  return grants;
}

export async function createPeriodWorld(drizzle: Drizzle): Promise<PeriodWorld> {
  const testDb = await createTestDatabase();
  // The approvals engine reads approval_requests outside a request transaction (it filters by scope itself), so the
  // hand-built services use the no-RLS test role, as the timesheets harness does.
  const app = createDb(testDb.appNoRlsUrl, { max: 4 });
  const owner = createDb(testDb.ownerUrl, { max: 2 });
  const db = drizzle({ client: app.pool as never });
  const ownerDb = drizzle({ client: owner.pool as never });

  const tenant = await createTenantWithEntity(app.pool);
  const scopeA1: TxScope = {
    tenantId: tenant.tenantId,
    organizationId: tenant.organizationId,
  };
  const idpOrgId = tenant.idpOrgId;

  async function staff(
    key: UserKey,
    role: RoleKey,
    name: string,
    extra: Partial<Record<Permission, AccessScope>> = {},
  ): Promise<string> {
    const userId = (await createStaffUser(app.pool, { ...scopeA1, idpOrgId, roleKeys: [role] }))
      .userId;
    await withTx(ownerDb, scopeA1, systemActor('test'), async (tx) => {
      await tx.execute(sql`UPDATE app.users SET display_name = ${name} WHERE id = ${userId}`);
    });
    records[key] = { userId, role, name, grants: grantsFor(role, extra) };
    return userId;
  }

  type UserRecord = {
    userId: string;
    role: RoleKey;
    name: string;
    grants: Grants;
  };
  const records = {} as Record<UserKey, UserRecord>;

  const hrExtra: Partial<Record<Permission, AccessScope>> = {
    'attendance.read': 'all',
    'attendance.correct': 'all',
    'attendance.period.lock': 'all',
    'approvals.requests.act': 'all',
  };
  const financeExtra: Partial<Record<Permission, AccessScope>> = {
    'payroll_input.lock': 'all',
  };

  await staff('U1', 'operations_officer', 'Employee One');
  await staff('U2', 'operations_officer', 'Manager One');
  await staff('U3', 'hr', 'Hana HR', hrExtra);
  await staff('U4', 'operations_officer', 'No Employee');
  await staff('U5', 'operations_officer', 'Other Employee');
  await staff('U6', 'finance', 'Fina Finance', financeExtra);
  await staff('U7', 'management', 'Mina Management');
  await staff('U8', 'hr', 'Second HR', hrExtra);
  await staff('U9', 'finance', 'Second Finance', financeExtra);

  const adminUserId = (
    await createStaffUser(app.pool, { ...scopeA1, idpOrgId, roleKeys: ['founder'] })
  ).userId;
  const adminRecord: UserRecord = {
    userId: adminUserId,
    role: 'founder',
    name: 'Founder Admin',
    grants: grantsFor('founder'),
  };
  await withTx(ownerDb, scopeA1, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.users SET display_name = ${adminRecord.name} WHERE id = ${adminUserId}`,
    );
  });

  async function insertEmployee(
    userId: string | null,
    employeeNo: string,
    legalName: string,
  ): Promise<string> {
    return await withTx(ownerDb, scopeA1, systemActor('test'), async (tx) => {
      const [row] = await tx
        .insert(employees)
        .values({
          tenantId: scopeA1.tenantId,
          organizationId: scopeA1.organizationId,
          employeeNo,
          legalName,
          userId,
          employmentType: 'permanent',
          status: 'active',
          createdBy: records.U3.userId,
        })
        .returning({ id: employees.id });
      if (row === undefined) throw new Error('no employee was written');
      return row.id;
    });
  }

  const E1 = await insertEmployee(records.U1.userId, 'E-001', 'Anita Break');
  const M1 = await insertEmployee(records.U2.userId, 'E-002', 'Manoj Manager');
  const E5 = await insertEmployee(records.U5.userId, 'E-005', 'Sita Other');
  await withTx(ownerDb, scopeA1, systemActor('test'), async (tx) => {
    await tx.insert(employeeManagerAssignments).values({
      tenantId: scopeA1.tenantId,
      organizationId: scopeA1.organizationId,
      employeeId: E1,
      managerEmployeeId: M1,
      kind: 'functional',
      effectiveFrom: '2026-01-01',
      createdBy: records.U3.userId,
    });
  });

  const registries = new Map<string, UserRecord>();
  for (const key of USER_KEYS) registries.set(records[key].userId, records[key]);
  registries.set(adminRecord.userId, adminRecord);

  const current = {
    userId: records.U1.userId,
    scope: scopeA1,
    roles: [records.U1.role] as RoleKey[],
    grants: records.U1.grants,
  };
  const principalNow = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...current.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId,
    roles: current.roles,
    departmentId: null,
    level: 'staff',
    status: 'active',
    grants: current.grants,
  });
  const caller = {
    current: () => ({
      scope: current.scope,
      actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
      principal: principalNow(),
    }),
  };
  const as = (userId: string) => {
    const record = registries.get(userId);
    if (record === undefined) throw new Error(`periodWorld: unknown user ${userId}`);
    current.userId = record.userId;
    current.scope = scopeA1;
    current.roles = [record.role];
    current.grants = record.grants;
  };

  const audit = new AuditService(db);
  const clockFn = clock;

  const roles: Partial<Record<RoleKey, string[]>> = {};
  const resetRoles = () => {
    roles.hr = [records.U3.userId, records.U8.userId];
    roles.finance = [records.U6.userId, records.U9.userId];
    roles.management = [records.U7.userId];
    roles.founder = [adminRecord.userId];
    roles.operations_head = [];
  };
  resetRoles();

  type Notice = {
    link: string;
    email?: { template: ApprovalEmailTemplate; vars: Record<string, string> };
  };
  const validate = (n: Notice) => {
    buildLink(WORKSPACE_URL, n.link);
    if (n.email !== undefined)
      renderEmail(n.email.template, n.email.vars, { workspaceUrl: WORKSPACE_URL });
    return Promise.resolve(undefined);
  };
  const notify = {
    notifyUser: vi.fn((_tx: unknown, n: Notice) => validate(n)),
    notifyRole: vi.fn((_tx: unknown, _role: unknown, n: Notice) => validate(n)),
  };
  const directory = {
    userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };

  as(adminRecord.userId);
  const admin = new ApprovalsAdminService(db, audit, caller, clockFn);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), clockFn);
  await admin.createWorkflow({
    key: ATTENDANCE_CORRECTION_DOCUMENT_TYPE,
    name: 'Attendance correction',
    spec: ATTENDANCE_CORRECTION_WORKFLOW_SPEC,
  });
  await publisher.publish(ATTENDANCE_CORRECTION_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
  await admin.createWorkflow({
    key: PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE,
    name: 'Payroll period reopening',
    spec: PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC,
  });
  await publisher.publish(PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
  as(records.U1.userId);

  const approvals = new ApprovalsService(
    db,
    audit,
    notify,
    directory,
    caller,
    clockFn,
    new RoleCache(db),
  );

  const reporting = new ReportingLineService();
  const structureRead = new StructureReadService(db, caller, reporting);
  const employeesService = new EmployeesService(db, caller, audit, structureRead);

  const calendar = new WorkCalendarService(db, caller);
  calendar.registerGenderLookup({ genderOf: () => Promise.resolve(null) });
  const inputs = new AttendanceDayInputsService();
  inputs.registerPunchSource(devicePunchSource());
  inputs.registerPunchSource(webCheckinSource());
  const shifts = new ShiftsService(db, caller, clockFn);
  const days = new AttendanceDaysService(
    db,
    caller,
    shifts,
    calendar,
    new LeaveRequestsReadService(db),
    inputs,
    clockFn,
  );
  const daysRead = new AttendanceDaysReadService(
    db,
    caller,
    employeesService,
    reporting,
    days,
    clockFn,
  );

  const periods = new AttendancePeriodsService();
  const periodsAdmin = new AttendancePeriodsAdminService(
    db,
    caller,
    periods,
    daysRead,
    approvals,
    audit,
    clockFn,
  );
  const corrections = new AttendanceCorrectionsService(
    db,
    caller,
    employeesService,
    reporting,
    periods,
    approvals,
    new NumberingService(),
    clockFn,
  );
  const correctionSubject = new AttendanceCorrectionSubject(periods);
  const reopenSubject = new PeriodReopenSubject(periods, audit);
  approvals.registerSubject(correctionSubject);
  approvals.registerSubject(reopenSubject);

  const policy = new AttendanceCorrectionOwnerPolicy(db, corrections);

  const storageRoot = await mkdtemp(join(tmpdir(), 'bos-h22-docs-'));
  const storage = new DiskStorageAdapter(storageRoot);
  const links = new SignedLinks(PDF_LINK_SECRET, new MemoryLinkStore(), () => clockFn().getTime());
  const queue = { add: vi.fn().mockResolvedValue({}) } as unknown as Queue;
  const authz: AuthzPort = {
    assert(action, resource) {
      if (!can(principalNow(), action, resource).allowed)
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'Forbidden',
          reason: 'no_permission',
        });
    },
  };
  const documents = new DocumentsService(db, storage, links, queue, authz, audit);
  documents.registerOwner(policy);

  inputs.registerPunchSource(correctionPunchSource());
  days.registerLockCheck({
    lockedDays: (tx, scope, from, to) => periods.lockedDays(tx, scope, from, to),
  });

  const users = {} as Record<UserKey, string>;
  const names = {} as Record<UserKey, string>;
  for (const key of USER_KEYS) {
    users[key] = records[key].userId;
    names[key] = records[key].name;
  }

  return {
    db,
    ownerDb,
    ownerPool: owner.pool,
    scopeA1,
    users,
    employees: { E1, M1, E5 },
    names,
    roles,
    as,
    caller,
    clock: clockFn,
    approvals,
    documents,
    inputs,
    days,
    daysRead,
    periods,
    periodsAdmin,
    corrections,
    reopenSubject,
    policy,
    close: async () => {
      await app.close();
      await owner.close();
      await testDb.drop();
      await rm(storageRoot, { recursive: true, force: true });
    },
  };
}
