// The People record reach (P7 unit H04, tests S1 to S8) on a real Postgres: `employees` is registered from this
// module's own file with team reach on employee.read, the list condition (`scopeWhereFor`) reaches the caller's own
// record and today's direct reports only, and the record check agrees with it row for row through the refs
// `employeeReadRefs` builds. S7 and S8 hold the chief's ruling 6: an exited manager identity reaches no old team,
// and a rehire under the same login reaches only the new direct report. Real: migrations, bos_app queries under
// row-level security. Faked: the principal.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.reach.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission, RehireEmployeeBody, Scope } from '@bos/contracts';
import { createParty, employeeBankAccounts, employeeIdentifiers, employees } from '@bos/db';
import { employeeManagerAssignments, employeePositionAssignments } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal, ResourceRef } from '../../platform/authz/principal';
import { readReachOf, recordReachOf } from '../../platform/authz/record-reach';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { employeeReadRef, employeeReadRefs } from './employees.reach';
import {
  addDays,
  addEmployee,
  addEntity,
  addManagerRow,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  exec,
  fakeCaller,
  HR_GRANTS,
  type StructureWorld,
} from './structure/test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
const today = kathmanduDateString(new Date());

/** The employees of S1's world, by why M reaches each one or not. */
type FixtureKey = 'me' | 'r1' | 'r2' | 'rx' | 'f' | 'e' | 'p' | 'other' | 'o' | 'n';
interface FixtureEmployee {
  employeeId: string;
  userId: string | null;
}
let E: Record<FixtureKey, FixtureEmployee>;
/** An employee of a second entity of the same tenant: a first-entity list never shows it. */
let foreignReportId: string;

function principalOf(userId: string, grants: [Permission, Scope][]): Principal {
  return fakeCaller(w, new Map(grants), userId).current().principal;
}

async function addProject(): Promise<string> {
  const { partyId } = await createParty(w.appPool, {
    tenantId: w.scope.tenantId,
    kind: 'customer',
    organizationId: w.scope.organizationId,
  });
  await exec(
    w,
    sql`UPDATE app.parties SET legal_name = 'Acme Pvt. Ltd.', address_line = 'Durbar Marg 1', address_city = 'Kathmandu'
        WHERE id = ${partyId} AND tenant_id = ${w.scope.tenantId}`,
  );
  await exec(
    w,
    sql`INSERT INTO app.customers (id, tenant_id)
        VALUES (${partyId}, ${w.scope.tenantId})`,
  );
  const id = randomUUID();
  await exec(
    w,
    sql`INSERT INTO app.projects (id, tenant_id, organization_id, code, name, origin, type, customer_party_id,
          project_manager_user_id, manual_reason)
        VALUES (${id}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${`PRJ-${id.slice(0, 8)}`}, 'Bridge',
                'manual', 'software', ${partyId}, ${w.hrUserId}, 'No handover yet')`,
  );
  return id;
}

/** Every employee of the world's entity, as the rows a list page reads. */
async function allRows() {
  return withTx(
    w.db,
    w.scope,
    { kind: 'user', id: w.hrUserId, correlationId: `test-${randomUUID()}` },
    async (tx) =>
      await tx
        .select({
          id: employees.id,
          tenantId: employees.tenantId,
          organizationId: employees.organizationId,
          userId: employees.userId,
        })
        .from(employees)
        .where(
          and(
            eq(employees.tenantId, w.scope.tenantId),
            eq(employees.organizationId, w.scope.organizationId),
          ),
        ),
    READ_ONLY,
  );
}

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
  E = {
    me: await addEmployee(w, { withLogin: true, legalName: 'Me Manager' }),
    r1: await addEmployee(w, { withLogin: true, legalName: 'Active Report' }),
    r2: await addEmployee(w, {
      withLogin: true,
      status: 'suspended',
      legalName: 'Suspended Report',
    }),
    rx: await addEmployee(w, { withLogin: true, status: 'exited', legalName: 'Exited Report' }),
    f: await addEmployee(w, { legalName: 'Future Report' }),
    e: await addEmployee(w, { legalName: 'Ended Report' }),
    p: await addEmployee(w, { legalName: 'Project Report' }),
    other: await addEmployee(w, { withLogin: true, legalName: 'Other Manager' }),
    o: await addEmployee(w, { legalName: 'Their Report' }),
    n: await addEmployee(w, { legalName: 'Nobody Report' }),
  };
  const me = E.me.employeeId;
  await addManagerRow(w, E.r1.employeeId, me, addDays(today, -30));
  await addManagerRow(w, E.r2.employeeId, me, today, today);
  await addManagerRow(w, E.rx.employeeId, me, addDays(today, -30));
  await addManagerRow(w, E.f.employeeId, me, addDays(today, 1));
  await addManagerRow(w, E.e.employeeId, me, addDays(today, -30), addDays(today, -1));
  await addManagerRow(w, E.o.employeeId, E.other.employeeId, addDays(today, -30));
  // A second entity of the same tenant with the same login as Me: the entity boundary still keeps it out.
  const meUserId = E.me.userId;
  if (meUserId === null) throw new Error('the Me employee must have a login');
  const otherEntity = await addEntity(w);
  const foreignManager = await addEmployee(otherEntity, {
    legalName: 'Other Entity Manager',
    userId: meUserId,
  });
  const foreign = await addEmployee(otherEntity, { legalName: 'Other Entity Report' });
  await addManagerRow(
    otherEntity,
    foreign.employeeId,
    foreignManager.employeeId,
    addDays(today, -30),
  );
  foreignReportId = foreign.employeeId;
  const projectId = await addProject();
  await buildServices(w, fakeCaller(w, HR_GRANTS)).managerRows.add(
    E.p.employeeId,
    { managerEmployeeId: me, kind: 'project', projectId, effectiveFrom: addDays(today, -30) },
    randomUUID(),
  );
});

afterAll(async () => {
  await closeStructureWorld(w);
});

const mOwn = () => {
  const userId = E.me.userId;
  if (userId === null) throw new Error('the Me employee must have a login');
  return principalOf(userId, [['employee.read', 'own']]);
};

/** What scopeWhereFor gives `p` on employee.read, as employee ids. */
async function listedFor(p: Principal): Promise<string[]> {
  const rows = await withTx(
    w.db,
    w.scope,
    { kind: 'user', id: p.userId, correlationId: `test-${randomUUID()}` },
    async (tx) =>
      await tx
        .select({ id: employees.id })
        .from(employees)
        .where(scopeWhereFor(p, employees, 'employee.read')),
    READ_ONLY,
  );
  return rows.map((r) => r.id).sort();
}

/** `employeeReadRefs` over every employee of the world's entity, as a list page builds the record checks. */
async function refsFor(p: Principal): Promise<ReadonlyMap<string, ResourceRef>> {
  const rows = await allRows();
  return withTx(
    w.db,
    w.scope,
    { kind: 'user', id: p.userId, correlationId: `test-${randomUUID()}` },
    async (tx) => await employeeReadRefs(tx, w.scope, rows),
    READ_ONLY,
  );
}

describe('the People record reach', () => {
  it("S1 scopeWhereFor reaches the caller's own record and today's direct reports only", async () => {
    const listed = await listedFor(mOwn());
    expect(listed).toEqual([E.me.employeeId, E.r1.employeeId, E.r2.employeeId].sort());
    expect(listed).not.toContain(foreignReportId);
  });

  it('S2 the record check agrees with the list for every row', async () => {
    const p = mOwn();
    const listed = new Set(await listedFor(p));
    const rows = await allRows();
    const refs = await withTx(
      w.db,
      w.scope,
      { kind: 'user', id: p.userId, correlationId: `test-${randomUUID()}` },
      async (tx) => await employeeReadRefs(tx, w.scope, rows),
      READ_ONLY,
    );
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) {
      const ref = refs.get(row.id);
      if (ref === undefined) throw new Error(`employeeReadRefs left out ${row.id}`);
      expect(can(p, 'employee.read', ref).allowed, row.id).toBe(listed.has(row.id));
    }
  });

  it("S3 employeeReadRef carries today's managers", async () => {
    const rows = await allRows();
    const r1Row = rows.find((r) => r.id === E.r1.employeeId);
    const nRow = rows.find((r) => r.id === E.n.employeeId);
    if (r1Row === undefined || nRow === undefined)
      throw new Error('the S1 fixture employees are missing');
    const { r1, n } = await withTx(
      w.db,
      w.scope,
      { kind: 'user', id: w.hrUserId, correlationId: `test-${randomUUID()}` },
      async (tx) => ({
        r1: await employeeReadRef(tx, w.scope, r1Row),
        n: await employeeReadRef(tx, w.scope, nRow),
      }),
      READ_ONLY,
    );
    const meUserId = E.me.userId;
    if (meUserId === null) throw new Error('the Me employee must have a login');
    expect(r1.managerUserIds).toEqual([meUserId]);
    expect(n.managerUserIds).toEqual([]);
  });

  it('S4 a manager whose login is gone reaches nothing', async () => {
    const unlinked = await addEmployee(w, { legalName: 'Unlinked Manager' });
    const report = await addEmployee(w, { legalName: 'Report Of Unlinked' });
    await addManagerRow(w, report.employeeId, unlinked.employeeId, addDays(today, -30));
    const rows = await allRows();
    const row = rows.find((r) => r.id === report.employeeId);
    if (row === undefined) throw new Error('the unlinked report is missing');
    const ref = await withTx(
      w.db,
      w.scope,
      { kind: 'user', id: w.hrUserId, correlationId: `test-${randomUUID()}` },
      async (tx) => await employeeReadRef(tx, w.scope, row),
      READ_ONLY,
    );
    expect(ref.managerUserIds).toEqual([]);
    expect(await listedFor(mOwn())).not.toContain(report.employeeId);
  });

  it('S5 importing the core module registers the employees reach', async () => {
    // A fresh module graph: the static import of employees.reach above must not be what registers it here.
    vi.resetModules();
    await import('./employees.core.module');
    const freshDb = await import('@bos/db');
    const freshReach = await import('../../platform/authz/record-reach');
    expect(freshReach.recordReachOf(freshDb.employees)?.managerVia?.employeeKey).toBe(
      freshDb.employees.id,
    );
    expect(freshReach.readReachOf('employee.read')).toEqual({
      creator: false,
      assignee: false,
      manager: true,
    });
  });

  it('S6 team reach stays off identifiers, bank accounts and personal fields', () => {
    expect(recordReachOf(employeeIdentifiers)?.managerVia).toBeUndefined();
    expect(recordReachOf(employeeBankAccounts)?.managerVia).toBeUndefined();
    expect(recordReachOf(employeePositionAssignments)?.managerVia).toBeUndefined();
    expect(recordReachOf(employeeManagerAssignments)?.managerVia).toBeUndefined();
    expect(readReachOf('employee.identifier.read')).toBeUndefined();
    expect(readReachOf('employee.bank.read')).toBeUndefined();
    expect(readReachOf('employee.personal.read')).toBeUndefined();
  });

  it("S7 an exited manager's retained login reaches no old team", async () => {
    // The exit move keeps the login and never closes the manager rows, so the record is exited while the login
    // stays active. The harness writes the row directly because ManagerAssignmentsService refuses an exited
    // manager: this is the assignment that was already open when the exit happened.
    const manager = await addEmployee(w, {
      withLogin: true,
      status: 'exited',
      legalName: 'Exited Manager',
    });
    const oldReport = await addEmployee(w, { legalName: 'Old Team Report' });
    await addManagerRow(w, oldReport.employeeId, manager.employeeId, addDays(today, -30));
    const managerUserId = manager.userId;
    if (managerUserId === null) throw new Error('the exited manager must keep a login');
    const login = await w.ownerPool.query<{ status: string }>(
      'SELECT status FROM app.users WHERE id = $1',
      [managerUserId],
    );
    expect(login.rows[0]?.status).toBe('active');
    const p = principalOf(managerUserId, [['employee.read', 'own']]);

    expect(await listedFor(p)).toEqual([manager.employeeId]);

    const refs = await refsFor(p);
    const oldRef = refs.get(oldReport.employeeId);
    if (oldRef === undefined) throw new Error('employeeReadRefs left out the old report');
    expect(oldRef.managerUserIds).toEqual([]);
    expect(can(p, 'employee.read', oldRef).allowed).toBe(false);
    const ownRef = refs.get(manager.employeeId);
    if (ownRef === undefined) throw new Error('employeeReadRefs left out the exited manager');
    expect(can(p, 'employee.read', ownRef).allowed).toBe(true);
  });

  it('S8 a rehire under the same login reaches only the new direct report', async () => {
    const manager = await addEmployee(w, {
      withLogin: true,
      status: 'exited',
      legalName: 'Leaver Manager',
    });
    const oldReport = await addEmployee(w, { legalName: 'Previous Team Report' });
    await addManagerRow(w, oldReport.employeeId, manager.employeeId, addDays(today, -30));
    const managerUserId = manager.userId;
    if (managerUserId === null) throw new Error('the exited manager must keep a login');
    const body: RehireEmployeeBody = {
      employeeNo: `RH-${randomUUID().slice(0, 8)}`,
      joinDate: today,
      employmentType: 'permanent',
      linkUser: true,
    };
    const rehired = await buildServices(w, fakeCaller(w, HR_GRANTS)).employees.rehire(
      manager.employeeId,
      body,
      randomUUID(),
    );
    expect(rehired.previousEmployeeId).toBe(manager.employeeId);
    const newReport = await addEmployee(w, { legalName: 'New Team Report' });
    await addManagerRow(w, newReport.employeeId, rehired.id, addDays(today, -30));
    const p = principalOf(managerUserId, [['employee.read', 'own']]);

    // Both records of the login stay readable as the caller's own; the old team does not come back.
    expect(await listedFor(p)).toEqual(
      [manager.employeeId, rehired.id, newReport.employeeId].sort(),
    );

    const refs = await refsFor(p);
    const newRef = refs.get(newReport.employeeId);
    if (newRef === undefined) throw new Error('employeeReadRefs left out the new report');
    expect(newRef.managerUserIds).toEqual([managerUserId]);
    expect(can(p, 'employee.read', newRef).allowed).toBe(true);
    const oldRef = refs.get(oldReport.employeeId);
    if (oldRef === undefined) throw new Error('employeeReadRefs left out the old report');
    expect(oldRef.managerUserIds).toEqual([]);
    expect(can(p, 'employee.read', oldRef).allowed).toBe(false);
  });
});
