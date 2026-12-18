// The integration world of the attendance unit (P7 unit H17, section 11): one tenant A with entities A1 and A2, an HR
// user per entity, three active employees, the caller of a service test, the audit service and the fixed clock.
// Real: migrations and the app role (RLS) for the services; the owner role seeds rows and reads the queue.
// Run: imported by src/modules/attendance/*.integration.test.ts
import { randomUUID } from 'node:crypto';

import type { Scope } from '@bos/contracts';
import { employees, type DbHandle } from '@bos/db';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { EmployeesService, type EmployeeRow } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../employees/structure/structure-read.service';
import {
  addEntity,
  addLogin,
  closeStructureWorld,
  createStructureWorld,
  fakeCaller,
  type Drizzle,
  type StructureWorld,
} from '../../employees/structure/test/harness';

export type { Drizzle };

/** What a service receives in place of AttendanceCaller (the caller is faked: there is no HTTP request). */
interface WorldCaller {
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
  userA1: string;
  userA2: string;
  employeeIds: { e1: string; e2: string; e4: string };
  close: () => Promise<void>;
}

const ATTENDANCE_GRANTS = new Map<string, Scope>([
  ['attendance.raw.read', 'all'],
  ['attendance.import', 'all'],
  ['attendance.config.manage', 'all'],
]);

/** The fixed clock of every attendance test: 11:45 in Kathmandu on 2026-12-07. */
const attendanceClock = (): Date => new Date('2026-12-07T06:00:00Z');

/** A file body for a parser: one line per entry, LF. */
export function fileOf(lines: string[]): Buffer {
  return Buffer.from(lines.join('\n'));
}

export async function attendanceWorld(drizzle: Drizzle): Promise<AttendanceWorld> {
  const a1 = await createStructureWorld(drizzle);
  const a2 = await addEntity(a1);
  const { db, ownerDb, ownerPool, scope: scopeA1, hrUserId: userA1 } = a1;
  const scopeA2 = a2.scope;
  const userA2 = await addLogin(a2);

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

  const worlds = new Map<string, StructureWorld>([
    [userA1, a1],
    [userA2, a2],
  ]);

  function caller(userId: string): WorldCaller {
    const world = worlds.get(userId);
    if (world === undefined) throw new Error(`attendanceWorld: unknown caller ${userId}`);
    return fakeCaller(world, ATTENDANCE_GRANTS, userId);
  }

  const e1 = (await insertEmployee(scopeA1, { employeeNo: 'E1', legalName: 'Employee E1' })).id;
  const e2 = (await insertEmployee(scopeA1, { employeeNo: 'E2', legalName: 'Employee E2' })).id;
  const e4 = (await insertEmployee(scopeA2, { employeeNo: 'E4', legalName: 'Employee E4' })).id;

  const structure = new StructureReadService(db, caller(userA1), new ReportingLineService());
  const employeesService = new EmployeesService(db, caller(userA1), audit, structure);

  async function queueRows(
    scope: TxScope,
  ): Promise<{ employeeId: string; workDate: string; reason: string }[]> {
    const { rows } = await ownerPool.query<{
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
    ownerPool,
    ownerDb,
    scopeA1,
    scopeA2,
    caller,
    employees: employeesService,
    audit,
    clock,
    insertEmployee,
    queueRows,
    userA1,
    userA2,
    employeeIds: { e1, e2, e4 },
    close: () => closeStructureWorld(a1),
  };
}
