// Test helpers of the structure tests (P7 unit H03): one tenant with an entity on a real Postgres, an HR login,
// departments and employees, a fake caller, and the services built by hand. Left out of the build (src/**/test/**).
import { randomUUID } from 'node:crypto';

import type { Permission, Scope } from '@bos/contracts';
import {
  createDb,
  createDepartment,
  createStaffUser,
  createTenantWithEntity,
  departments,
  employeeManagerAssignments,
  employeePositionAssignments,
  employees,
  positions,
  scoped,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { eq, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import { EmployeesCaller } from '../../employees.caller';
import { EmployeesService } from '../../employees.service';
import { ManagerAssignmentsService } from '../manager-assignments.service';
import { PositionAssignmentsService } from '../position-assignments.service';
import { PositionsService } from '../positions.service';
import { ReportingLineService } from '../reporting-line.service';
import { StructureReadService } from '../structure-read.service';

export interface StructureWorld {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
  ownerDb: Db;
  scope: TxScope;
  idpOrgId: string;
  hrUserId: string;
}

/** The grants of HR in these tests. */
export const HR_GRANTS = new Map<string, Scope>([
  ['employee.directory.read', 'all'],
  ['employee.read', 'all'],
  ['people.structure.manage', 'all'],
]);

/**
 * Drizzle comes in from the test file: a *.test.ts may import the driver, this helper may not (eslint.config.mjs
 * D32, as in leads/test/harness.ts). The pools come from createDb of @bos/db.
 */
export type Drizzle = (options: { client: never }) => Db;

export async function createStructureWorld(
  drizzle?: Drizzle,
  opts: { appRole?: 'rls' | 'noRls'; maxApp?: number } = {},
): Promise<StructureWorld> {
  const testDb = await createTestDatabase();
  const appUrl = opts.appRole === 'noRls' ? testDb.appNoRlsUrl : testDb.appUrl;
  const app = createDb(appUrl, { max: opts.maxApp ?? 4 });
  const owner = createDb(testDb.ownerUrl, { max: 2 });
  const db = drizzle ? drizzle({ client: app.pool as never }) : (app.db as unknown as Db);
  const ownerDb = drizzle ? drizzle({ client: owner.pool as never }) : (owner.db as unknown as Db);
  const tenant = await createTenantWithEntity(app.pool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const hrUserId = (await createStaffUser(app.pool, { ...scope, idpOrgId: tenant.idpOrgId }))
    .userId;
  return {
    testDb,
    appPool: app.pool,
    ownerPool: owner.pool,
    db,
    ownerDb,
    scope,
    idpOrgId: tenant.idpOrgId,
    hrUserId,
  };
}

export async function closeStructureWorld(w: StructureWorld | undefined): Promise<void> {
  await w?.appPool.end();
  await w?.ownerPool.end();
  await w?.testDb.drop();
}

/** A department of the world's entity, with `headUserId` as its head when given. */
export async function addDepartment(
  w: StructureWorld,
  name: string,
  headUserId: string | null = null,
): Promise<string> {
  const { departmentId } = await createDepartment(w.appPool, { ...w.scope, name });
  if (headUserId !== null) await setHead(w, departmentId, headUserId);
  return departmentId;
}

export async function setHead(
  w: StructureWorld,
  departmentId: string,
  headUserId: string,
): Promise<void> {
  await withTx(w.db, w.scope, systemActor('test'), async (tx) => {
    await tx
      .update(departments)
      .set({ headUserId })
      .where(scoped(w.scope).where(departments, eq(departments.id, departmentId)));
  });
}

/** A staff login of the world's entity, in `departmentId` when given; `inactive` through the owner pool. */
export async function addLogin(
  w: StructureWorld,
  opts: { departmentId?: string; status?: 'active' | 'inactive' } = {},
): Promise<string> {
  const { userId } = await createStaffUser(w.appPool, {
    ...w.scope,
    idpOrgId: w.idpOrgId,
    ...(opts.departmentId === undefined ? {} : { departmentId: opts.departmentId }),
  });
  if (opts.status === 'inactive')
    await exec(w, sql`UPDATE app.users SET status = 'inactive' WHERE id = ${userId}`);
  return userId;
}

export async function addEmployee(
  w: StructureWorld,
  opts: {
    withLogin?: boolean;
    loginStatus?: 'active' | 'inactive';
    departmentId?: string;
    status?: 'onboarding' | 'active' | 'suspended' | 'exited';
    userId?: string;
    legalName?: string;
    employeeNo?: string;
  } = {},
): Promise<{ employeeId: string; userId: string | null }> {
  const userId =
    opts.userId ??
    (opts.withLogin
      ? await addLogin(w, {
          ...(opts.departmentId === undefined ? {} : { departmentId: opts.departmentId }),
          ...(opts.loginStatus === undefined ? {} : { status: opts.loginStatus }),
        })
      : null);
  const status = opts.status ?? 'active';
  const suffix = randomUUID().slice(0, 8);
  const employeeId = await withTx(w.db, w.scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: w.scope.tenantId,
        organizationId: w.scope.organizationId,
        employeeNo: opts.employeeNo ?? `T-${suffix}`,
        legalName: opts.legalName ?? `Person ${suffix}`,
        employmentType: 'permanent',
        status,
        userId,
        createdBy: w.hrUserId,
        ...(status === 'exited' ? { exitDate: '2026-01-31', exitReason: 'Resigned' } : {}),
      })
      .returning({ id: employees.id });
    return row!.id;
  });
  return { employeeId, userId };
}

/** A caller of `userId` (default: HR) in the world's entity with `grants` (BC-backend 16c shape). */
export function fakeCaller(
  w: StructureWorld,
  grants: Map<string, Scope>,
  userId: string = w.hrUserId,
): EmployeesCaller {
  const principal: Principal = {
    userId,
    zitadelUserId: `z-${userId}`,
    ...w.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: w.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: grants as Map<Permission, Scope>,
  };
  return {
    current: () => ({
      scope: w.scope,
      actor: { kind: 'user' as const, id: userId, correlationId: `test-${randomUUID()}` },
      principal,
    }),
  };
}

export function buildServices(
  w: StructureWorld,
  caller: EmployeesCaller,
): {
  line: ReportingLineService;
  read: StructureReadService;
  positions: PositionsService;
  positionRows: PositionAssignmentsService;
  managerRows: ManagerAssignmentsService;
  employees: EmployeesService;
} {
  const line = new ReportingLineService();
  const read = new StructureReadService(w.db, caller, line);
  const employeesService = new EmployeesService(w.db, caller, new AuditService(w.db), read);
  return {
    line,
    read,
    positions: new PositionsService(w.db, caller),
    positionRows: new PositionAssignmentsService(w.db, caller, employeesService),
    managerRows: new ManagerAssignmentsService(w.db, caller, employeesService),
    employees: employeesService,
  };
}

/** Runs `fn` in a read transaction of the world's entity (for the services that take the caller's tx). */
export function inTx<T>(
  w: StructureWorld,
  fn: (tx: Parameters<Parameters<typeof withTx>[3]>[0]) => Promise<T>,
): Promise<T> {
  return withTx(w.db, w.scope, systemActor('test'), fn, { audit: 'lazy' });
}

/** A Kathmandu day `days` after `day` (YYYY-MM-DD, AD). */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A position of `departmentId`, written as the database sees it (no service). */
export async function addPosition(
  w: StructureWorld,
  departmentId: string,
  title = `Position ${randomUUID().slice(0, 6)}`,
): Promise<string> {
  return withTx(w.db, w.scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(positions)
      .values({ ...w.scope, title, departmentId, createdBy: w.hrUserId })
      .returning({ id: positions.id });
    return row!.id;
  });
}

/** A dated position row of an employee (primary unless told), written as the database sees it. */
export async function addPositionRow(
  w: StructureWorld,
  employeeId: string,
  positionId: string,
  from: string,
  opts: { to?: string | null; isPrimary?: boolean } = {},
): Promise<string> {
  return withTx(w.db, w.scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employeePositionAssignments)
      .values({
        ...w.scope,
        employeeId,
        positionId,
        effectiveFrom: from,
        effectiveTo: opts.to ?? null,
        isPrimary: opts.isPrimary ?? true,
        createdBy: w.hrUserId,
      })
      .returning({ id: employeePositionAssignments.id });
    return row!.id;
  });
}

/** A functional manager row: `employeeId` reports to `managerEmployeeId` from `from` (to `to`). */
export async function addManagerRow(
  w: StructureWorld,
  employeeId: string,
  managerEmployeeId: string,
  from: string,
  to: string | null = null,
): Promise<string> {
  return withTx(w.db, w.scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employeeManagerAssignments)
      .values({
        ...w.scope,
        employeeId,
        managerEmployeeId,
        kind: 'functional',
        effectiveFrom: from,
        effectiveTo: to,
        createdBy: w.hrUserId,
      })
      .returning({ id: employeeManagerAssignments.id });
    return row!.id;
  });
}

/** A second legal entity of the world's tenant, as a world of its own (same database and pools). */
export async function addEntity(w: StructureWorld): Promise<StructureWorld> {
  const id = randomUUID();
  const scope = { tenantId: w.scope.tenantId, organizationId: id };
  await withTx(w.db, scope, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${w.scope.tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    );
  });
  // HR's login also works in the second entity.
  await withTx(w.db, scope, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.user_entities (tenant_id, organization_id, user_id, is_default)
          VALUES (${w.scope.tenantId}, ${id}, ${w.hrUserId}, false)`,
    );
  });
  return { ...w, scope };
}

/** Runs one SQL statement as bos_app in a write transaction of the world's entity (audited tables need withTx). */
export async function exec(w: StructureWorld, statement: SQL): Promise<void> {
  await withTx(w.db, w.scope, systemActor('test'), async (tx) => {
    await tx.execute(statement);
  });
}

/** A real transaction whose watched query pauses until another transaction commits a concurrent change. */
export function dbPausingBeforeManagerHistory(
  db: Db,
  watchedTable: object,
  historyReady: () => void,
  continueHistory: Promise<void>,
): Db {
  const wrapBuilder = (builder: object, watch: boolean): object =>
    new Proxy(builder, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (property === 'then' && watch && typeof value === 'function') {
          return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
            historyReady();
            const then = value as (...args: unknown[]) => unknown;
            return continueHistory.then(() => then.call(target, resolve, reject));
          };
        }
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        return (...args: unknown[]) =>
          wrapBuilder(
            method.apply(target, args) as object,
            watch || (property === 'from' && args[0] === watchedTable),
          );
      },
    });
  const wrapTx = (tx: DbTransaction): DbTransaction =>
    new Proxy(tx, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        if (property === 'select')
          return (...args: unknown[]) => wrapBuilder(method.apply(target, args) as object, false);
        return (...args: unknown[]) => method.apply(target, args);
      },
    });
  return new Proxy(db, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (property === 'transaction')
        return (run: (tx: DbTransaction) => Promise<unknown>, ...args: unknown[]) =>
          method.call(target, (tx: DbTransaction) => run(wrapTx(tx)), ...args);
      return (...args: unknown[]) => method.apply(target, args);
    },
  });
}
