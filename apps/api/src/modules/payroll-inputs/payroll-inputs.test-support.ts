// The shared integration world of P7 H23 (payroll inputs): real Postgres with all migrations, real services and the
// real audit and notification stack; the attendance day, leave, calendar, payout and advance reads are fakes whose
// fixtures the tests set on the world (plan/units/H23.md section 11).
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  PEOPLE_PROPOSED_GRANTS,
  type AccessScope,
  type Permission,
  type RoleKey,
} from '@bos/contracts';
import {
  attendanceCorrections,
  attendancePeriods,
  createStaffUser,
  createTenantWithEntity,
  employees,
  rolePermissions,
  scoped,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { CoreConfig } from '../../platform/config/config';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { UserMirror } from '../../platform/users/user-mirror';
import { UsersService } from '../../platform/users/users.service';
import { SqlUsersStore } from '../../platform/users/users.store';
import { FakeSignOutMarks } from '../../platform/users/users.fakes';
import type { AttendanceDayRow } from '../attendance/days/attendance-days-read.service';
import type { AttendancePeriodRef } from '../attendance/periods/periods.service';
import { displayNameOf } from '../employees/employees.rules';
import type { EmployeesService } from '../employees/employees.service';
import type { AdvanceBalance } from '../expenses/advances/travel-advances.service';
import type { PayoutHandoff } from '../expenses/handoffs/expense-payout.port';
import type { ApprovedLeaveDay } from '../leave/requests/leave-requests-read.service';
import { PayrollManualInputsService } from './manual-inputs.service';
import type { PayrollInputsCaller } from './payroll-inputs.caller';
import { PayrollRegisterBuilder } from './register-builder';
import { PayrollRegistersService } from './registers.service';

export type PayrollWorldUserKey = 'UH' | 'UL' | 'UF' | 'UX';

export interface RecoveryCall {
  advanceId: string;
  payrollInputLineId: string;
  amountNpr: string;
  entryDate: string;
}

export interface AdvancesRealFake {
  calls: RecoveryCall[];
  recordPayrollRecovery: (tx: unknown, scope: TxScope, input: RecoveryCall) => Promise<void>;
}

export interface PayrollWorld {
  testDb: TestDatabase;
  db: Db;
  ownerDb: Db;
  appPool: Pool;
  ownerPool: Pool;
  scope: TxScope;
  idpOrgId: string;
  users: Record<PayrollWorldUserKey, string>;
  names: Record<PayrollWorldUserKey, string>;
  roles: Record<PayrollWorldUserKey, RoleKey>;
  employees: { E1: string; E2: string; E3: string };
  P: AttendancePeriodRef;
  Q: AttendancePeriodRef;
  caller: { current: () => { scope: TxScope; actor: Actor; principal: Principal } };
  as: (key: PayrollWorldUserKey, grants?: Principal['grants']) => void;
  setPrincipal: (principal: Principal) => void;
  currentPrincipal: () => Principal;
  dayRows: AttendanceDayRow[];
  leaveDays: ApprovedLeaveDay[];
  pendingLeave: { employeeId: string; count: number }[];
  unpublishedYears: number[];
  handoffs: PayoutHandoff[];
  balances: AdvanceBalance[];
  shiftOnResult: {
    breakMinutes: number;
    fullDayMinutes: number;
    halfDayMinutes: number;
  } | null;
  audit: AuditService;
  notify: NotifyService;
  usersDirectory: UsersService;
  builder: PayrollRegisterBuilder;
  manualInputs: PayrollManualInputsService;
  registers: PayrollRegistersService;
  periods: {
    getPeriod: (tx: unknown, scope: TxScope, periodId: string) => Promise<AttendancePeriodRef>;
    registerReopenListener: (listener: unknown) => void;
  };
  listeners: unknown[];
  days: {
    daysBetween: (
      tx: unknown,
      scope: TxScope,
      from: string,
      to: string,
      employeeIds?: readonly string[],
    ) => Promise<AttendanceDayRow[]>;
  };
  leave: {
    approvedDaysBetween: () => Promise<ApprovedLeaveDay[]>;
    pendingCountBetween: () => Promise<{ employeeId: string; count: number }[]>;
  };
  calendar: {
    workingDaysBetween: () => Promise<{
      days: string;
      skipped: never[];
      unpublishedBsYears: number[];
    }>;
  };
  payouts: { listOpenHandoffs: () => Promise<PayoutHandoff[]> };
  advances: {
    outstandingOn: () => Promise<AdvanceBalance[]>;
    recordPayrollRecovery: AdvancesRealFake['recordPayrollRecovery'];
  };
  advancesReal: AdvancesRealFake;
  shifts: {
    shiftOn: () => Promise<{
      breakMinutes: number;
      fullDayMinutes: number;
      halfDayMinutes: number;
    } | null>;
  };
  addPeriod: (values: {
    periodStart: string;
    periodEnd: string;
    bsYear: number;
    bsMonth: number;
    status: 'open' | 'locked';
  }) => Promise<string>;
  addCorrection: (values: {
    employeeId: string;
    workDate: string;
    kind: 'missed_punch' | 'wrong_time' | 'remote_work' | 'on_duty';
    requestedIn?: string | null;
    requestedOut?: string | null;
    number?: string;
    status?: string;
    lockedPeriod?: boolean;
    filedBy?: string;
  }) => Promise<string>;
  close: () => Promise<void>;
}

export async function buildPayrollWorld(): Promise<PayrollWorld> {
  const testDb = await createTestDatabase();
  const appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  const ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  const db = drizzle({ client: appPool }) as unknown as Db;
  const ownerDb = drizzle({ client: ownerPool }) as unknown as Db;

  const tenant = await createTenantWithEntity(ownerPool);
  const scope: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const idpOrgId = tenant.idpOrgId;

  async function staffUser(key: PayrollWorldUserKey, role: RoleKey, name: string): Promise<string> {
    const { userId } = await createStaffUser(ownerPool, {
      ...scope,
      idpOrgId,
      roleKeys: [role],
    });
    await withTx(ownerDb, scope, systemActor('test'), async (tx) => {
      await tx.execute(sql`UPDATE app.users SET display_name = ${name} WHERE id = ${userId}`);
    });
    void key;
    return userId;
  }

  const users = {} as Record<PayrollWorldUserKey, string>;
  const names: Record<PayrollWorldUserKey, string> = {
    UH: 'Hana HR',
    UL: 'Lokesh HR Head',
    UF: 'Fina Finance',
    UX: 'Umesh Staff',
  };
  const roles: Record<PayrollWorldUserKey, RoleKey> = {
    UH: 'hr',
    UL: 'hr',
    UF: 'finance',
    UX: 'operations_officer',
  };
  users.UH = await staffUser('UH', 'hr', names.UH);
  users.UL = await staffUser('UL', 'hr', names.UL);
  users.UF = await staffUser('UF', 'finance', names.UF);
  users.UX = await staffUser('UX', 'operations_officer', names.UX);

  await withTx(ownerDb, scope, systemActor('test'), async (tx) => {
    const rows: { roleKey: RoleKey; permission: Permission }[] = [
      { roleKey: 'hr', permission: 'payroll_input.read' },
      { roleKey: 'hr', permission: 'payroll_input.prepare' },
      { roleKey: 'hr', permission: 'payroll_input.lock' },
      { roleKey: 'finance', permission: 'payroll_input.read' },
      { roleKey: 'finance', permission: 'payroll_input.manual.approve' },
    ];
    for (const row of rows) {
      await tx.insert(rolePermissions).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        roleKey: row.roleKey,
        permission: row.permission,
        scope: 'all',
        seeded: false,
      });
    }
  });

  const emps = {} as { E1: string; E2: string; E3: string };
  await withTx(ownerDb, scope, systemActor('test'), async (tx) => {
    const insert = async (values: {
      id: string;
      employeeNo: string;
      legalName: string;
      userId?: string | null;
      joinDate?: string | null;
      exitDate?: string | null;
      exitReason?: string | null;
      status?: 'active' | 'exited';
    }) => {
      await tx.insert(employees).values({
        id: values.id,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo: values.employeeNo,
        legalName: values.legalName,
        userId: values.userId ?? null,
        joinDate: values.joinDate ?? null,
        exitDate: values.exitDate ?? null,
        exitReason: values.exitReason ?? null,
        status: values.status ?? 'active',
      });
    };
    emps.E1 = randomUUID();
    emps.E2 = randomUUID();
    emps.E3 = randomUUID();
    await insert({
      id: emps.E1,
      employeeNo: 'E-001',
      legalName: 'Employee One',
      userId: users.UX,
      joinDate: '2025-01-01',
    });
    await insert({ id: emps.E2, employeeNo: 'E-002', legalName: 'Employee Two' });
    await insert({
      id: emps.E3,
      employeeNo: 'E-003',
      legalName: 'Employee Three',
      joinDate: '2025-01-01',
      exitDate: '2026-10-01',
      exitReason: 'Left',
      status: 'exited',
    });
  });

  const P: AttendancePeriodRef = {
    id: randomUUID(),
    periodStart: '2026-11-17',
    periodEnd: '2026-12-15',
    bsYear: 2083,
    bsMonth: 8,
    status: 'locked',
  };
  const Q: AttendancePeriodRef = {
    id: randomUUID(),
    periodStart: '2026-12-16',
    periodEnd: '2027-01-14',
    bsYear: 2083,
    bsMonth: 9,
    status: 'open',
  };
  await withTx(ownerDb, scope, systemActor('test'), async (tx) => {
    await tx.insert(attendancePeriods).values({
      id: P.id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      periodStart: P.periodStart,
      periodEnd: P.periodEnd,
      bsYear: P.bsYear,
      bsMonth: P.bsMonth,
      status: 'locked',
      lockCount: 1,
      lockedBy: users.UH,
      lockedAt: new Date('2026-12-16T06:00:00Z'),
    });
    await tx.insert(attendancePeriods).values({
      id: Q.id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      periodStart: Q.periodStart,
      periodEnd: Q.periodEnd,
      bsYear: Q.bsYear,
      bsMonth: Q.bsMonth,
      status: 'open',
    });
  });

  function grantsFor(role: RoleKey, extra: Principal['grants'] = new Map()): Principal['grants'] {
    const grants = new Map(
      Object.entries(DEFAULT_ROLE_PERMISSIONS[role] ?? {}) as [Permission, AccessScope][],
    );
    for (const [permission, scopeValue] of Object.entries(PEOPLE_PROPOSED_GRANTS[role] ?? {}) as [
      Permission,
      AccessScope,
    ][]) {
      grants.set(permission, scopeValue);
    }
    for (const [permission, scopeValue] of extra) grants.set(permission, scopeValue);
    return grants;
  }

  const state: { userId: string; roles: RoleKey[]; grants: Principal['grants'] } = {
    userId: users.UH,
    roles: ['hr'],
    grants: grantsFor('hr'),
  };

  const principalOf = (): Principal => ({
    userId: state.userId,
    zitadelUserId: `z-${state.userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId,
    roles: state.roles,
    departmentId: null,
    level: 'staff',
    status: 'active',
    grants: state.grants,
  });

  const caller = {
    current: () => ({
      scope,
      actor: { kind: 'user' as const, id: state.userId, correlationId: 'test-corr' },
      principal: principalOf(),
    }),
  };

  const advancesReal: AdvancesRealFake = {
    calls: [],
    async recordPayrollRecovery(_tx, _scope, input) {
      advancesReal.calls.push(input);
    },
  };

  const world = {
    testDb,
    db,
    ownerDb,
    appPool,
    ownerPool,
    scope,
    idpOrgId,
    users,
    names,
    roles,
    employees: emps,
    P,
    Q,
    caller,
    dayRows: [],
    leaveDays: [],
    pendingLeave: [],
    unpublishedYears: [],
    handoffs: [],
    balances: [],
    shiftOnResult: { breakMinutes: 30, fullDayMinutes: 450, halfDayMinutes: 225 },
    listeners: [],
    advancesReal,
  } as PayrollWorld;

  world.as = (key, grants) => {
    state.userId = users[key];
    state.roles = [roles[key]];
    state.grants = grants ?? grantsFor(roles[key]);
  };
  world.setPrincipal = (principal) => {
    state.userId = principal.userId;
    state.roles = [...principal.roles];
    state.grants = principal.grants;
  };
  world.currentPrincipal = principalOf;

  world.audit = new AuditService(db);
  const store = new SqlUsersStore(db);
  world.usersDirectory = new UsersService(
    new UserMirror(db, store, {} as never, {} as never, new FakeSignOutMarks()),
    store,
    {} as never,
    db,
    world.audit,
    new FakeSignOutMarks(),
  );
  world.notify = new NotifyService(
    db,
    {
      WORKSPACE_PUBLIC_URL: 'https://app.example.com',
      PORTAL_PUBLIC_URL: 'https://portal.example.com',
    } as CoreConfig,
    world.usersDirectory,
    {} as Queue,
  );

  world.days = {
    daysBetween: async (_tx, _scope, from, to, employeeIds) =>
      world.dayRows.filter(
        (row) =>
          from <= row.workDate &&
          row.workDate <= to &&
          (employeeIds === undefined || employeeIds.includes(row.employeeId)),
      ),
  };
  world.leave = {
    approvedDaysBetween: async () => world.leaveDays,
    pendingCountBetween: async () => world.pendingLeave,
  };
  world.calendar = {
    workingDaysBetween: async () => ({
      days: '0.00',
      skipped: [],
      unpublishedBsYears: world.unpublishedYears,
    }),
  };
  world.payouts = {
    listOpenHandoffs: async () => world.handoffs,
  };
  world.advances = {
    outstandingOn: async () => world.balances,
    recordPayrollRecovery: advancesReal.recordPayrollRecovery.bind(advancesReal),
  };
  world.shifts = {
    shiftOn: async () => world.shiftOnResult,
  };
  world.periods = {
    getPeriod: async (tx, _scope, periodId) => {
      const query = (tx as { select: typeof db.select })
        .select()
        .from(attendancePeriods)
        .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, periodId)))
        .limit(1);
      const [row] = await query;
      if (row === undefined) {
        const { periodNotFound } = await import('../attendance/periods/periods.rules');
        throw periodNotFound();
      }
      return {
        id: row.id,
        periodStart: row.periodStart,
        periodEnd: row.periodEnd,
        bsYear: row.bsYear,
        bsMonth: row.bsMonth,
        status: row.status,
      };
    },
    registerReopenListener: (listener) => {
      world.listeners.push(listener);
    },
  };
  const employeesFake = {
    getEmployeeRef: async (tx: unknown, _scope: TxScope, employeeId: string) => {
      const query = (tx as { select: typeof db.select })
        .select()
        .from(employees)
        .where(scoped(scope).where(employees, eq(employees.id, employeeId)))
        .limit(1);
      const [row] = await query;
      if (row === undefined) {
        const { notFound } = await import('./payroll-inputs.rules');
        throw notFound('Employee');
      }
      return {
        id: row.id,
        employeeNo: row.employeeNo,
        displayName: displayNameOf(row),
        userId: row.userId,
      };
    },
  };

  world.builder = new PayrollRegisterBuilder(
    world.days as never,
    world.leave as never,
    world.calendar as never,
    world.payouts as never,
    world.advances as never,
    world.shifts as never,
  );
  world.manualInputs = new PayrollManualInputsService(
    db,
    caller as unknown as PayrollInputsCaller,
    employeesFake as unknown as EmployeesService,
    world.periods as never,
  );
  const periodsAdminFake = {
    requestReopen: () => {
      throw new Error('periodsAdmin is not implemented in the unit world');
    },
  };
  world.registers = new PayrollRegistersService(
    db,
    caller as unknown as PayrollInputsCaller,
    world.periods as never,
    periodsAdminFake as never,
    world.builder,
    world.audit,
    world.notify,
    world.usersDirectory,
  );

  world.addPeriod = async (values) => {
    const id = randomUUID();
    await withTx(ownerDb, scope, systemActor('test'), async (tx) => {
      await tx.insert(attendancePeriods).values({
        id,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        periodStart: values.periodStart,
        periodEnd: values.periodEnd,
        bsYear: values.bsYear,
        bsMonth: values.bsMonth,
        status: values.status,
        ...(values.status === 'locked'
          ? { lockedBy: users.UH, lockedAt: new Date('2026-12-16T06:00:00Z'), lockCount: 1 }
          : {}),
      });
    });
    return id;
  };
  world.addCorrection = async (values) => {
    const id = randomUUID();
    await withTx(ownerDb, scope, systemActor('test'), async (tx) => {
      await tx.insert(attendanceCorrections).values({
        id,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        number: values.number ?? `ATC-${id.slice(0, 8)}`,
        employeeId: values.employeeId,
        workDate: values.workDate,
        kind: values.kind,
        requestedIn:
          values.requestedIn === undefined || values.requestedIn === null
            ? null
            : new Date(values.requestedIn),
        requestedOut:
          values.requestedOut === undefined || values.requestedOut === null
            ? null
            : new Date(values.requestedOut),
        reason: 'Correction',
        status: (values.status ?? 'approved') as never,
        lockedPeriod: values.lockedPeriod ?? true,
        filedBy: values.filedBy ?? users.UH,
      });
    });
    return id;
  };

  world.close = async () => {
    await appPool.end();
    await ownerPool.end();
    await testDb.drop();
  };

  world.as('UH');
  return world;
}
