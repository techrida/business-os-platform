// Integration test of dated position and manager rows (P7 unit H03, tests A1 to A9): PositionAssignmentsService
// and ManagerAssignmentsService on a real Postgres. Real: migrations, the guard trigger, bos_app queries, the
// services, the audit triggers. Faked: the caller.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/structure/assignments.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ManagerAssignmentDtoSchema, PositionAssignmentDtoSchema } from '@bos/contracts';
import { createParty, employeeManagerAssignments, employeePositionAssignments } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { Db, DbTransaction } from '../../../platform/db/db.module';
import {
  addDays,
  addDepartment,
  addEmployee,
  addManagerRow,
  addPosition,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  exec,
  fakeCaller,
  HR_GRANTS,
  type StructureWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
const hr = () => buildServices(w, fakeCaller(w, HR_GRANTS));

/** A real transaction whose manager-history query pauses until another transaction commits a revocation. */
function dbPausingBeforeManagerHistory(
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

async function addProject(name: string): Promise<string> {
  const { partyId } = await createParty(w.appPool, {
    tenantId: w.scope.tenantId,
    kind: 'customer',
    organizationId: w.scope.organizationId,
  });
  await exec(
    w,
    sql`INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
        VALUES (${partyId}, ${w.scope.tenantId}, ${`CUS-${partyId.slice(0, 8)}`}, 'Acme Pvt. Ltd.', 'acme',
                'Durbar Marg 1', 'Kathmandu')`,
  );
  const id = randomUUID();
  await exec(
    w,
    sql`INSERT INTO app.projects (id, tenant_id, organization_id, code, name, origin, type, customer_party_id,
          project_manager_user_id, manual_reason)
        VALUES (${id}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${`PRJ-${id.slice(0, 8)}`}, ${name},
                'manual', 'software', ${partyId}, ${w.hrUserId}, 'No handover yet')`,
  );
  return id;
}

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
});

afterAll(async () => {
  await closeStructureWorld(w);
});

describe('dated position rows', () => {
  it('A1 adds a primary position and lists it with title and department', async () => {
    const dept = await addDepartment(w, 'Survey');
    const positionId = await addPosition(w, dept, 'Surveyor');
    const e = await addEmployee(w);
    const added = await hr().positionRows.add(
      e.employeeId,
      { positionId, effectiveFrom: '2026-01-01', isPrimary: true },
      randomUUID(),
    );
    expect(PositionAssignmentDtoSchema.parse(added)).toMatchObject({
      positionTitle: 'Surveyor',
      departmentName: 'Survey',
      effectiveTo: null,
    });
    const listed = await hr().positionRows.list(e.employeeId);
    expect(listed.map((r) => r.id)).toEqual([added.id]);
  });

  it('A2 maps an overlapping position row to assignment_overlap', async () => {
    const positionId = await addPosition(w, await addDepartment(w, 'Fleet'));
    const e = await addEmployee(w);
    await hr().positionRows.add(
      e.employeeId,
      { positionId, effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30', isPrimary: true },
      randomUUID(),
    );
    await expect(
      hr().positionRows.add(
        e.employeeId,
        { positionId, effectiveFrom: '2026-06-30', isPrimary: true },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'assignment_overlap' } });
  });

  it('A3 refuses a retired position and an exited employee', async () => {
    const dept = await addDepartment(w, 'Stores');
    const retired = await addPosition(w, dept, 'Storekeeper');
    await exec(
      w,
      sql`UPDATE app.positions SET status = 'retired', retired_at = now() WHERE id = ${retired}`,
    );
    const e = await addEmployee(w);
    await expect(
      hr().positionRows.add(
        e.employeeId,
        { positionId: retired, effectiveFrom: '2026-01-01', isPrimary: true },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'conflict' } });
    const gone = await addEmployee(w, { status: 'exited' });
    await expect(
      hr().positionRows.add(
        gone.employeeId,
        { positionId: await addPosition(w, dept), effectiveFrom: '2026-01-01', isPrimary: true },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'employee_status_invalid' } });
  });
});

describe('dated manager rows', () => {
  it('rechecks team reach after reading manager history when another transaction revokes it', async () => {
    const manager = await addEmployee(w, { withLogin: true });
    const report = await addEmployee(w);
    const today = kathmanduDateString(new Date());
    const assignmentId = await addManagerRow(
      w,
      report.employeeId,
      manager.employeeId,
      '2026-01-01',
    );
    let signalHistory!: () => void;
    const historyReady = new Promise<void>((resolve) => {
      signalHistory = resolve;
    });
    let allowHistory!: () => void;
    const continueHistory = new Promise<void>((resolve) => {
      allowHistory = resolve;
    });
    const managerServices = buildServices(
      {
        ...w,
        db: dbPausingBeforeManagerHistory(
          w.db,
          employeeManagerAssignments,
          signalHistory,
          continueHistory,
        ),
      },
      fakeCaller(w, new Map([['employee.read', 'own']]), manager.userId!),
    );

    const response = managerServices.managerRows.list(report.employeeId);
    await historyReady;
    try {
      await exec(
        w,
        sql`UPDATE app.employee_manager_assignments
            SET effective_to = ${addDays(today, -1)}, end_reason = 'ACCESS REVOKED DURING READ'
            WHERE id = ${assignmentId}`,
      );
    } finally {
      allowHistory();
    }

    await expect(response).rejects.toMatchObject({ status: 404 });
  }, 30_000);

  it('rechecks team reach after reading position history when another transaction revokes it', async () => {
    const manager = await addEmployee(w, { withLogin: true });
    const report = await addEmployee(w);
    const today = kathmanduDateString(new Date());
    const managerAssignmentId = await addManagerRow(
      w,
      report.employeeId,
      manager.employeeId,
      '2026-01-01',
    );
    const departmentId = await addDepartment(w, 'Position history');
    const positionId = await addPosition(w, departmentId, 'Concurrent position');
    await hr().positionRows.add(
      report.employeeId,
      { positionId, effectiveFrom: '2026-01-01', isPrimary: true },
      randomUUID(),
    );
    let signalHistory!: () => void;
    const historyReady = new Promise<void>((resolve) => {
      signalHistory = resolve;
    });
    let allowHistory!: () => void;
    const continueHistory = new Promise<void>((resolve) => {
      allowHistory = resolve;
    });
    const managerServices = buildServices(
      {
        ...w,
        db: dbPausingBeforeManagerHistory(
          w.db,
          employeePositionAssignments,
          signalHistory,
          continueHistory,
        ),
      },
      fakeCaller(w, new Map([['employee.read', 'own']]), manager.userId!),
    );

    const response = managerServices.positionRows.list(report.employeeId);
    await historyReady;
    try {
      await exec(
        w,
        sql`UPDATE app.employee_manager_assignments
            SET effective_to = ${addDays(today, -1)}, end_reason = 'POSITION ACCESS REVOKED DURING READ'
            WHERE id = ${managerAssignmentId}`,
      );
    } finally {
      allowHistory();
    }

    await expect(response).rejects.toMatchObject({ status: 404 });
  }, 30_000);

  it('rechecks team reach after reading line manager when another transaction revokes it', async () => {
    const manager = await addEmployee(w, { withLogin: true });
    const report = await addEmployee(w);
    const today = kathmanduDateString(new Date());
    const assignmentId = await addManagerRow(
      w,
      report.employeeId,
      manager.employeeId,
      '2026-01-01',
    );
    let signalHistory!: () => void;
    const historyReady = new Promise<void>((resolve) => {
      signalHistory = resolve;
    });
    let allowHistory!: () => void;
    const continueHistory = new Promise<void>((resolve) => {
      allowHistory = resolve;
    });
    const managerServices = buildServices(
      {
        ...w,
        db: dbPausingBeforeManagerHistory(
          w.db,
          employeeManagerAssignments,
          signalHistory,
          continueHistory,
        ),
      },
      fakeCaller(w, new Map([['employee.read', 'own']]), manager.userId!),
    );

    const response = managerServices.read.lineManager(report.employeeId, today);
    await historyReady;
    try {
      await exec(
        w,
        sql`UPDATE app.employee_manager_assignments
            SET effective_to = ${addDays(today, -1)}, end_reason = 'LINE MANAGER ACCESS REVOKED DURING READ'
            WHERE id = ${assignmentId}`,
      );
    } finally {
      allowHistory();
    }

    await expect(response).rejects.toMatchObject({ status: 404 });
  }, 30_000);

  it('A4 adds a functional manager and a project manager', async () => {
    const e = await addEmployee(w);
    const m = await addEmployee(w, { legalName: 'Penny Pincher' });
    const pm = await addEmployee(w, { legalName: 'Gantt Chartwell' });
    const projectId = await addProject('Bridge over the Bagmati');
    await hr().managerRows.add(
      e.employeeId,
      { managerEmployeeId: m.employeeId, kind: 'functional', effectiveFrom: '2026-01-01' },
      randomUUID(),
    );
    await hr().managerRows.add(
      e.employeeId,
      { managerEmployeeId: pm.employeeId, kind: 'project', projectId, effectiveFrom: '2026-02-01' },
      randomUUID(),
    );
    const listed = (await hr().managerRows.list(e.employeeId)).map((r) =>
      ManagerAssignmentDtoSchema.parse(r),
    );
    expect(listed.map((r) => [r.kind, r.manager.displayName, r.projectName])).toEqual([
      ['functional', 'Penny Pincher', null],
      ['project', 'Gantt Chartwell', 'Bridge over the Bagmati'],
    ]);
  });

  it('A5 maps a loop to reporting_loop and self to reporting_loop', async () => {
    const a = await addEmployee(w);
    const b = await addEmployee(w);
    await addManagerRow(w, a.employeeId, b.employeeId, '2026-01-01');
    await expect(
      hr().managerRows.add(
        b.employeeId,
        { managerEmployeeId: a.employeeId, kind: 'functional', effectiveFrom: '2026-01-01' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'reporting_loop' } });
    await expect(
      hr().managerRows.add(
        a.employeeId,
        { managerEmployeeId: a.employeeId, kind: 'functional', effectiveFrom: '2027-01-01' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'reporting_loop' } });
  });

  it('A6 refuses a project row without a project with 400', async () => {
    const e = await addEmployee(w);
    const m = await addEmployee(w);
    await expect(
      hr().managerRows.add(
        e.employeeId,
        { managerEmployeeId: m.employeeId, kind: 'project', effectiveFrom: '2026-01-01' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('A7 ends a row; an end before the start is 400', async () => {
    const e = await addEmployee(w);
    const m = await addEmployee(w);
    const row = await hr().managerRows.add(
      e.employeeId,
      { managerEmployeeId: m.employeeId, kind: 'functional', effectiveFrom: '2026-03-01' },
      randomUUID(),
    );
    await expect(
      hr().managerRows.end(e.employeeId, row.id, {
        expectedVersion: row.version,
        effectiveTo: '2026-02-01',
      }),
    ).rejects.toMatchObject({ status: 400 });
    const ended = await hr().managerRows.end(e.employeeId, row.id, {
      expectedVersion: row.version,
      effectiveTo: '2026-04-30',
      endReason: 'Moved to the Pokhara site',
    });
    expect(ended).toMatchObject({
      effectiveTo: '2026-04-30',
      endReason: 'Moved to the Pokhara site',
    });
  });

  it('A8 a caller with employee.read own sees only their own rows', async () => {
    const e1 = await addEmployee(w, { withLogin: true });
    const e2 = await addEmployee(w);
    const m = await addEmployee(w);
    await addManagerRow(w, e1.employeeId, m.employeeId, '2026-01-01');
    await addManagerRow(w, e2.employeeId, m.employeeId, '2026-01-01');
    const own = buildServices(w, fakeCaller(w, new Map([['employee.read', 'own']]), e1.userId!));
    await expect(own.managerRows.list(e1.employeeId)).resolves.toHaveLength(1);
    await expect(own.positionRows.list(e1.employeeId)).resolves.toEqual([]);
    await expect(own.managerRows.list(e2.employeeId)).rejects.toMatchObject({ status: 404 });
    await expect(own.positionRows.list(e2.employeeId)).rejects.toMatchObject({ status: 404 });
  });

  it('A9 writes one audit row per insert', async () => {
    const e = await addEmployee(w);
    const m = await addEmployee(w);
    const row = await hr().managerRows.add(
      e.employeeId,
      { managerEmployeeId: m.employeeId, kind: 'functional', effectiveFrom: '2026-01-01' },
      randomUUID(),
    );
    const { rows } = await w.ownerPool.query<{ action: string }>(
      `SELECT action FROM audit.audit_events
        WHERE entity_type = 'employee_manager_assignments' AND entity_id::text = $1`,
      [row.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['employee_manager_assignments.insert']);
  });
});
