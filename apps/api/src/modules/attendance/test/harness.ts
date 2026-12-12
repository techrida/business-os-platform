// The integration world of the attendance unit (P7 unit H17, section 11): one tenant A with entities A1 and A2, an HR
// user per entity, three active employees, the caller of a service test, the audit service and the fixed clock.
// Real: migrations and the app role (RLS) for the services; the owner role seeds rows and reads the queue.
// Run: imported by src/modules/attendance/*.integration.test.ts
import { randomUUID } from 'node:crypto';

import {
  createDb,
  createStaffUser,
  createTenantWithEntity,
  employees,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { EmployeesService, type EmployeeRow } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../employees/structure/structure-read.service';

/** What a service receives in place of AttendanceCaller (the caller is faked: there is no HTTP request). */
export interface WorldCaller {
  current(): { scope: TxScope; actor: Actor; principal: Principal };
}

export interface AttendanceWorld {
  /** bos_app with RLS: the services run on it. */
  db: Db;
  /** The owner role: seeding rows and reading the recalculation queue outside a request. */
  ownerPool: DbHandle['pool'];
  /** The owner role as a drizzle handle, for a test that seeds inside withTx. */
  ownerDb: Db;
  scopeA1: TxScope;
  scopeA2: TxScope;
  /** The caller of a service test, bound to the entity of `userId`; each test may switch user. */
  caller: (userId: string) => WorldCaller;
  employees: EmployeesService;
  audit: AuditService;
  clock: () => Date;
  /** An employee row written as bos_owner, in any state; returns the row. */
  insertEmployee: (
    scope: TxScope,
    row?: Partial<typeof employees.$inferInsert>,
  ) => Promise<EmployeeRow>;
  /** The recalculation queue of H02 for one entity, as bos_owner, ordered by day then employee. */
  queueRows: (
    scope: TxScope,
  ) => Promise<{ employeeId: string; workDate: string; reason: string }[]>;
  // Handles the tests and the later import worker need. Additive to the section 11 list.
  testDb: TestDatabase;
  userA1: string;
  userA2: string;
  employeeIds: { e1: string; e2: string; e4: string };
  close: () => Promise<void>;
}

/** The drizzle factory: a *.test.ts may import the driver, this helper may not (eslint.config.mjs D32). */
export type Drizzle = (options: { client: never }) => Db;

/** The fixed clock of every attendance test: 11:45 in Kathmandu on 2026-12-07. */
export const attendanceClock = (): Date => new Date('2026-12-07T06:00:00Z');

/** A file body for a parser: one line per entry, LF. */
export function fileOf(lines: string[]): Buffer {
  return Buffer.from(lines.join('\n'));
}

/** A new legal entity of the tenant, created after the migrations. */
async function createEntity(ownerDb: Db, tenantId: string): Promise<TxScope> {
  const id = randomUUID();
  await withTx(ownerDb, { tenantId, organizationId: id }, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    );
  });
  return { tenantId, organizationId: id };
}

export async function attendanceWorld(drizzle: Drizzle): Promise<AttendanceWorld> {
  const testDb = await createTestDatabase();
  // The app role with RLS for the services; the owner role for seeding and reading the queue. The driver stays in
  // the *.test.ts that hands in `drizzle` (the import boundary of eslint.config.mjs).
  const app = createDb(testDb.appUrl, { max: 4 });
  const owner = createDb(testDb.ownerUrl, { max: 2 });
  const db = drizzle({ client: app.pool as never });
  const ownerDb = drizzle({ client: owner.pool as never });

  const tenant = await createTenantWithEntity(app.pool);
  const scopeA1: TxScope = {
    tenantId: tenant.tenantId,
    organizationId: tenant.organizationId,
  };
  const scopeA2 = await createEntity(ownerDb, tenant.tenantId);
  const userA1 = (await createStaffUser(app.pool, { ...scopeA1, idpOrgId: tenant.idpOrgId }))
    .userId;
  const userA2 = (await createStaffUser(app.pool, { ...scopeA2, idpOrgId: tenant.idpOrgId }))
    .userId;

  const audit = new AuditService(db);
  const clock = attendanceClock;

  async function insertEmployee(
    scope: TxScope,
    row: Partial<typeof employees.$inferInsert> = {},
  ): Promise<EmployeeRow> {
    return await withTx(ownerDb, scope, systemActor('test'), async (tx) => {
      const [written] = await tx
        .insert(employees)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeNo: `E-${randomUUID().slice(0, 8)}`,
          legalName: 'Seed Person',
          employmentType: 'permanent',
          status: 'active',
          ...row,
        })
        .returning();
      if (written === undefined) throw new Error('no employee was written');
      return written;
    });
  }

  const scopes = new Map<string, TxScope>([
    [userA1, scopeA1],
    [userA2, scopeA2],
  ]);

  function caller(userId: string): WorldCaller {
    const scope = scopes.get(userId);
    if (scope === undefined) throw new Error(`attendanceWorld: unknown caller ${userId}`);
    return {
      current: () => ({
        scope,
        actor: { kind: 'user' as const, id: userId, correlationId: 'test-corr' },
        principal: {
          userId,
          zitadelUserId: `z-${userId}`,
          ...scope,
          orgKind: 'staff',
          partyId: null,
          idpOrgId: tenant.idpOrgId,
          roles: [],
          departmentId: null,
          status: 'active',
          grants: new Map([
            ['attendance.raw.read', 'all'],
            ['attendance.import', 'all'],
            ['attendance.config.manage', 'all'],
          ]),
        } satisfies Principal,
      }),
    };
  }

  const e1 = (await insertEmployee(scopeA1, { employeeNo: 'E1', legalName: 'Employee E1' })).id;
  const e2 = (await insertEmployee(scopeA1, { employeeNo: 'E2', legalName: 'Employee E2' })).id;
  const e4 = (await insertEmployee(scopeA2, { employeeNo: 'E4', legalName: 'Employee E4' })).id;

  const structure = new StructureReadService(db, caller(userA1), new ReportingLineService());
  const employeesService = new EmployeesService(db, caller(userA1), audit, structure);

  async function queueRows(
    scope: TxScope,
  ): Promise<{ employeeId: string; workDate: string; reason: string }[]> {
    const { rows } = await owner.pool.query<{
      employee_id: string;
      work_date: string;
      reason: string;
    }>(
      `SELECT employee_id, work_date::text AS work_date, reason
         FROM ops.attendance_recalc_queue
        WHERE tenant_id = $1 AND organization_id = $2
        ORDER BY work_date, employee_id`,
      [scope.tenantId, scope.organizationId],
    );
    return rows.map((row) => ({
      employeeId: row.employee_id,
      workDate: row.work_date,
      reason: row.reason,
    }));
  }

  return {
    db,
    ownerPool: owner.pool,
    ownerDb,
    scopeA1,
    scopeA2,
    caller,
    employees: employeesService,
    audit,
    clock,
    insertEmployee,
    queueRows,
    testDb,
    userA1,
    userA2,
    employeeIds: { e1, e2, e4 },
    close: async () => {
      await app.close();
      await owner.close();
      await testDb.drop();
    },
  };
}
