// Shared setup for the leave integration tests (P7 unit H11; Testcontainers Postgres, needs Docker).
// Real: migrations as bos_owner, the leave services and EmployeesService on bos_app (so RLS and the 0390 constraints
// run). Seeding and reads outside a request use the no-RLS test role. Faked: the caller (no HTTP request) and the
// clock (today is 2026-12-07 in Kathmandu).
// Not a test file itself: vitest only runs *.test.ts. Each test file opens the pools (only test files may import the
// driver) and hands them over.
import { randomUUID } from 'node:crypto';

import type { LeavePolicyInput } from '@bos/contracts';
import {
  createStaffUser,
  createTenantWithEntity,
  employees,
  leaveTypes,
  type FixturePool,
} from '@bos/db';
import type { TestDatabase } from '@bos/db/testing';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { EmployeesService, type EmployeeRow } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../employees/structure/structure-read.service';
import { LeaveAccrualService } from '../leave-accrual.service';
import { LeaveBalancesService } from '../leave-balances.service';
import { LeaveConfigService } from '../leave-config.service';
import { LeaveYearsService } from '../leave-years.service';
import { DEFAULT_LEAVE_TYPES } from '../leave.rules';

export type Grants = Principal['grants'];

/** HR: every leave permission over the whole entity. */
export const HR: Grants = new Map([
  ['leave.read', 'all'],
  ['leave.sensitive.read', 'all'],
  ['leave.config.manage', 'all'],
  ['leave.balance.adjust', 'all'],
]);

/** Today is 2026-12-07 in Kathmandu. */
export const clock = (): Date => new Date('2026-12-07T06:00:00Z');

/** The whole BS month that holds 2026-11-20: read from the helper, never hard-coded. */
const held = bsMonthOfDay('2026-11-20');
export const M = bsMonthRange(held.bsYear, held.bsMonth);

/** A monthly rule earning `days` from `effectiveFrom`, open-ended, for everyone. */
export function monthlyRule(
  days: string,
  effectiveFrom: string,
  extra: Partial<LeavePolicyInput> = {},
): LeavePolicyInput {
  return {
    effectiveFrom,
    accrualMethod: 'monthly',
    accrualDays: days,
    eligibility: {},
    allowHalfDay: true,
    allowNegative: false,
    countNonWorkingDays: false,
    payrollImpact: 'none',
    ...extra,
  };
}

/** A pool the fixtures can write through and the test can close. */
export type TestPool = FixturePool & { end(): Promise<void> };

/** What a test file opens: the test database, its pools and their drizzle wrappers. */
export interface LeaveWorldHandles<P extends TestPool> {
  testDb: TestDatabase;
  /** bos_app with RLS: the services run on it. */
  appPool: P;
  /** The no-RLS test role: seeding and reads outside a request only. */
  seedPool: P;
  db: Db;
  seedDb: Db;
}

export interface LeaveWorld<P extends TestPool = TestPool> extends LeaveWorldHandles<P> {
  scopeA1: TxScope;
  scopeA2: TxScope;
  idpOrgId: string;
  /** U1: the acting HR user, and E1's login. */
  userU1: string;
  /** Who calls; each test may change it. */
  current: { scope: TxScope; userId: string; grants: Grants };
  caller: {
    current: () => {
      scope: TxScope;
      actor: { kind: 'user'; id: string; correlationId: string };
      principal: Principal;
    };
  };
  employeesSvc: EmployeesService;
  config: LeaveConfigService;
  balances: LeaveBalancesService;
  years: LeaveYearsService;
  accrual: LeaveAccrualService;
  close(): Promise<void>;
}

export async function createLeaveWorld<P extends TestPool>(
  handles: LeaveWorldHandles<P>,
): Promise<LeaveWorld<P>> {
  const { testDb, appPool, seedPool, db, seedDb } = handles;

  const tenant = await createTenantWithEntity(seedPool);
  const scopeA1 = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const scopeA2 = await createEntity(seedDb, scopeA1.tenantId);
  const userU1 = (await createStaffUser(seedPool, { ...scopeA1, idpOrgId: tenant.idpOrgId }))
    .userId;

  const current = { scope: scopeA1, userId: userU1, grants: HR };
  const caller = {
    current: () => ({
      scope: current.scope,
      actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
      principal: {
        userId: current.userId,
        zitadelUserId: 'z-user-1',
        ...current.scope,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: 'unused',
        roles: [],
        departmentId: null,
        status: 'active',
        grants: current.grants,
      } satisfies Principal,
    }),
  };

  const employeesSvc = new EmployeesService(
    db,
    caller,
    new AuditService(db),
    new StructureReadService(db, caller, new ReportingLineService()),
  );
  const config = new LeaveConfigService(db, caller, clock);
  const balances = new LeaveBalancesService(db, caller, employeesSvc, config, clock);
  const years = new LeaveYearsService(db, caller, balances, config, clock);
  const accrual = new LeaveAccrualService(db, caller, years, balances, config, clock);

  return {
    testDb,
    appPool,
    seedPool,
    db,
    seedDb,
    scopeA1,
    scopeA2,
    idpOrgId: tenant.idpOrgId,
    userU1,
    current,
    caller,
    employeesSvc,
    config,
    balances,
    years,
    accrual,
    close: async () => {
      await appPool.end();
      await seedPool.end();
      await testDb.drop();
    },
  };
}

/** A new legal entity of the tenant, created after the migrations, so it has no leave types. */
export async function createEntity(seedDb: Db, tenantId: string): Promise<TxScope> {
  const id = randomUUID();
  await withTx(seedDb, { tenantId, organizationId: id }, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    );
  });
  return { tenantId, organizationId: id };
}

/** The nine shipped draft types, as 0391 writes them for an entity that existed at migration time. */
export async function seedDefaultTypes(world: LeaveWorld, scope: TxScope): Promise<void> {
  await withTx(world.seedDb, scope, systemActor('test'), async (tx) => {
    await tx
      .insert(leaveTypes)
      .values(DEFAULT_LEAVE_TYPES.map((t) => ({ ...scope, ...t })))
      .onConflictDoNothing();
  });
}

/** The id of the type with `key` in the entity. */
export async function typeIdOf(world: LeaveWorld, scope: TxScope, key: string): Promise<string> {
  const { rows } = await world.seedDb.execute<{ id: string }>(
    sql`SELECT id FROM app.leave_types
         WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND key = ${key}`,
  );
  if (rows[0] === undefined) throw new Error(`no leave type ${key}`);
  return rows[0].id;
}

/** An employee row written straight to the table, in any state. */
export async function insertEmployee(
  world: LeaveWorld,
  scope: TxScope,
  values: Partial<typeof employees.$inferInsert> = {},
): Promise<EmployeeRow> {
  return withTx(world.seedDb, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo: `E-${randomUUID().slice(0, 8)}`,
        legalName: 'Seed Person',
        employmentType: 'permanent',
        status: 'active',
        ...values,
      })
      .returning();
    if (row === undefined) throw new Error('no employee was written');
    return row;
  });
}

/** Runs `fn` in a transaction of the services' pool, as the daily job would (system actor, RLS on). */
export function inTx<T>(
  world: Pick<LeaveWorld, 'db'>,
  scope: TxScope,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  return withTx(world.db, scope, systemActor('test'), fn);
}

/** Ledger rows of one employee, read outside a request. */
type LedgerRow = {
  entryKind: string;
  days: string;
  leaveTypeId: string;
  leaveYearId: string;
  sourceId: string;
  sourceType: string;
};

export async function ledgerOf(world: LeaveWorld, employeeId: string): Promise<LedgerRow[]> {
  const { rows } = await world.seedDb.execute<LedgerRow>(
    sql`SELECT entry_kind AS "entryKind", days::text AS days, leave_type_id AS "leaveTypeId",
               leave_year_id AS "leaveYearId", source_id AS "sourceId", source_type AS "sourceType"
          FROM app.leave_balance_entries WHERE employee_id = ${employeeId} ORDER BY created_at, id`,
  );
  return rows;
}
