// The team reach of the People record (P7 unit H04, tests T1 to T8) on a real Postgres: a manager reads, read only,
// the employment fields, position history, manager history and line manager of today's direct reports, and never
// writes them; the reach ends with the assignment. Real: migrations, bos_app queries under row-level security, the
// services, the audit triggers. Faked: the principal. Chief rulings 4, 5 and 7 (2026-12-12) are asserted inside T4
// (protected employee-number search and completeness filter) and T8 (nested refs, the route's historical userId and
// the department-head fallback).
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.team-reach.integration.test.ts
import 'reflect-metadata';

import { ListEmployeesQuerySchema, type Permission, type Scope } from '@bos/contracts';
import { employeeManagerAssignments, employees } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { employeeResource } from './employees.rules';
import {
  addDays,
  addDepartment,
  addEmployee,
  addManagerRow,
  addPosition,
  addPositionRow,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  dbPausingBeforeManagerHistory,
  exec,
  fakeCaller,
  HR_GRANTS,
  inTx,
  type StructureWorld,
} from './structure/test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
const today = kathmanduDateString(new Date());
/** Days inside R1's first manager row (H, a stranger) and their second (R2, today's direct report). */
const H_DAY = '2020-06-15';
const R2_DAY = '2023-06-15';

/** The employees of the world, by the part each plays in T1 to T8. */
type FixtureKey = 'me' | 'r1' | 'r2' | 'rx' | 's' | 'sx' | 'h' | 't6';
interface FixtureEmployee {
  employeeId: string;
  userId: string | null;
}
let E: Record<FixtureKey, FixtureEmployee>;

/** The grants of the manager M: every staff role's own read, nothing that writes another person. */
const MANAGER_GRANTS: [Permission, Scope][] = [
  ['employee.directory.read', 'all'],
  ['employee.read', 'own'],
  ['employee.personal.read', 'own'],
  ['employee.personal.write', 'own'],
  ['employee.identifier.read', 'own'],
];

function userIdOf(key: FixtureKey): string {
  const userId = E[key].userId;
  if (userId === null) throw new Error(`the ${key} employee must have a login`);
  return userId;
}

function principalOf(userId: string, grants: [Permission, Scope][]): Principal {
  return fakeCaller(w, new Map<string, Scope>(grants), userId).current().principal;
}

const managerCaller = () => fakeCaller(w, new Map<string, Scope>(MANAGER_GRANTS), userIdOf('me'));
const manager = () => buildServices(w, managerCaller());
const hr = () => buildServices(w, fakeCaller(w, HR_GRANTS));
/** HR with the personal and identifier groups too, for the positive controls of T1 and T3. */
const fullHr = () => {
  const grants = new Map<string, Scope>(HR_GRANTS);
  grants.set('employee.personal.read', 'all');
  grants.set('employee.identifier.read', 'all');
  return buildServices(w, fakeCaller(w, grants));
};

/** The employee number of a fixture row, read inside the world's scope. */
async function employeeNoOf(employeeId: string): Promise<string> {
  const row = await inTx(w, async (tx) => {
    const [found] = await tx
      .select({ employeeNo: employees.employeeNo })
      .from(employees)
      .where(
        and(
          eq(employees.tenantId, w.scope.tenantId),
          eq(employees.organizationId, w.scope.organizationId),
          eq(employees.id, employeeId),
        ),
      );
    return found;
  });
  if (row === undefined) throw new Error(`employee ${employeeId} is missing`);
  return row.employeeNo;
}

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
  E = {
    me: await addEmployee(w, { withLogin: true, legalName: 'Manny Manager' }),
    r1: await addEmployee(w, { withLogin: true, legalName: 'Rita Report' }),
    r2: await addEmployee(w, { withLogin: true, status: 'suspended', legalName: 'Ravi Report' }),
    rx: await addEmployee(w, { withLogin: true, status: 'exited', legalName: 'Rex Report' }),
    s: await addEmployee(w, { withLogin: true, status: 'suspended', legalName: 'Sara Stranger' }),
    sx: await addEmployee(w, { legalName: 'Sam Stranger' }),
    h: await addEmployee(w, { withLogin: true, legalName: 'Hana History' }),
    t6: await addEmployee(w, { legalName: 'Tara Ending' }),
  };
  const me = E.me.employeeId;
  // R1's manager line: H (a stranger), then R2 (M's suspended direct report), then M today. R2 is the historical
  // manager M may reach only through the team reach (ruling 7: eligible number, no login id).
  await addManagerRow(w, E.r1.employeeId, E.h.employeeId, '2020-01-01', '2021-01-01');
  await addManagerRow(w, E.r1.employeeId, E.r2.employeeId, '2022-01-01', addDays(today, -1));
  await addManagerRow(w, E.r1.employeeId, me, today);
  await addManagerRow(w, E.r2.employeeId, me, addDays(today, -30));
  await addManagerRow(w, E.rx.employeeId, me, addDays(today, -30));
  await addManagerRow(w, E.t6.employeeId, me, addDays(today, -30));
  // One position row of R1, so T5 reads a real history rather than an empty list.
  const departmentId = await addDepartment(w, 'Survey');
  const positionId = await addPosition(w, departmentId, 'Surveyor');
  await addPositionRow(w, E.r1.employeeId, positionId, addDays(today, -30));
});

afterAll(async () => {
  await closeStructureWorld(w);
});

describe('the team reach of a manager', () => {
  it("T1 a manager reads a direct report's employment record", async () => {
    const dto = await manager().employees.get(E.r1.employeeId);
    expect(dto).toMatchObject({
      id: E.r1.employeeId,
      employeeNo: await employeeNoOf(E.r1.employeeId),
      status: 'active',
    });
    expect(dto).toHaveProperty('joinDate');
    // The manager holds personal.read and identifier.read own, yet neither group widens through the team reach.
    expect(dto).not.toHaveProperty('dateOfBirth');
    expect(dto).not.toHaveProperty('identifiers');
    // Positive control: an all grant does carry the groups, so their absence above is the reach's rule.
    const everything = await fullHr().employees.get(E.r1.employeeId);
    expect(everything).toHaveProperty('dateOfBirth');
    expect(everything).toHaveProperty('identifiers');
  });

  it('T2 a manager reads a suspended direct report, not a suspended stranger', async () => {
    await expect(manager().employees.get(E.r2.employeeId)).resolves.toMatchObject({
      id: E.r2.employeeId,
      status: 'suspended',
    });
    await expect(manager().employees.get(E.s.employeeId)).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found' },
    });
  });

  it('T3 a manager cannot write a direct report', async () => {
    const m = manager();
    const principal = principalOf(userIdOf('me'), MANAGER_GRANTS);
    const reportRef = employeeResource({
      tenantId: w.scope.tenantId,
      organizationId: w.scope.organizationId,
      userId: E.r1.userId,
    });

    // The positive control is a real self write: the grant exists and works on the caller's own record.
    const own = await m.employees.get(E.me.employeeId);
    if (own.version === undefined) throw new Error('the own record must carry its version');
    const written = await m.employees.updatePersonal(E.me.employeeId, {
      expectedVersion: own.version,
      personal: { personalEmail: 'self-control@example.test' },
    });
    expect(written.personalEmail).toBe('self-control@example.test');

    // The report write is refused for its scope, not for a missing permission.
    const report = await hr().employees.get(E.r1.employeeId);
    if (report.version === undefined) throw new Error('the report must carry its version');
    await expect(
      m.employees.updatePersonal(E.r1.employeeId, {
        expectedVersion: report.version,
        personal: { personalEmail: 'report-write@example.test' },
      }),
    ).rejects.toMatchObject({ status: 404, response: { code: 'not_found' } });
    expect((await fullHr().employees.get(E.r1.employeeId)).personalEmail).toBeNull();

    expect(can(principal, 'employee.personal.write', reportRef)).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(principal, 'employee.write', reportRef)).toEqual({
      allowed: false,
      reason: 'no_permission',
    });
    expect(can(principal, 'people.structure.manage')).toEqual({
      allowed: false,
      reason: 'no_permission',
    });
  });

  it('T4 the list gives a manager the employee.read fields of direct reports only', async () => {
    const q = (query: Record<string, unknown>) => ListEmployeesQuerySchema.parse(query);
    const page = await manager().employees.list(q({ limit: 50, offset: 0 }));
    const item = (employeeId: string) => page.items.find((i) => i.id === employeeId);

    expect(item(E.r1.employeeId)?.employeeNo).toBe(await employeeNoOf(E.r1.employeeId));
    expect(item(E.r2.employeeId)?.employeeNo).toBe(await employeeNoOf(E.r2.employeeId));
    const activeStranger = item(E.sx.employeeId);
    expect(activeStranger).toBeDefined();
    expect(activeStranger).not.toHaveProperty('employeeNo');
    expect(item(E.rx.employeeId)).toBeUndefined();

    // Ruling 4: the employee-number search uses the same employee.read reach as the list, so a direct report is
    // found by its unique number; a stranger's number stays unmatched and its count stays zero.
    const byReportNo = await manager().employees.list(
      q({ q: await employeeNoOf(E.r1.employeeId), limit: 50, offset: 0 }),
    );
    expect(byReportNo.items.map((i) => i.id)).toEqual([E.r1.employeeId]);
    expect(byReportNo.total).toBe(1);

    const byStrangerNo = await manager().employees.list(
      q({ q: await employeeNoOf(E.sx.employeeId), limit: 50, offset: 0 }),
    );
    expect(byStrangerNo).toEqual({ items: [], total: 0 });

    const beyondOffset = await manager().employees.list(
      q({ q: await employeeNoOf(E.r1.employeeId), limit: 1, offset: 1 }),
    );
    expect(beyondOffset).toEqual({ items: [], total: 1 });
    const emptyMatch = await manager().employees.list(
      q({ q: 'no employee number or name matches this', limit: 1, offset: 0 }),
    );
    expect(emptyMatch).toEqual({ items: [], total: 0 });

    // PostgreSQL's installed collation defines directory ILIKE behavior. Directory matching stays in SQL so
    // Unicode case folding (including names whose lowercase form uses Greek final sigma) matches the database.
    const finalSigma = await addEmployee(w, { legalName: 'ΟΣ' });
    const exactSubstring = await addEmployee(w, { legalName: 'ΚΩΣΤΑΣ' });
    const databaseMatches = await inTx(w, async (tx) => {
      const rows = await tx
        .select({ id: employees.id })
        .from(employees)
        .where(
          and(
            eq(employees.tenantId, w.scope.tenantId),
            eq(employees.organizationId, w.scope.organizationId),
            sql`${employees.legalName} ILIKE ${'%σ%'}`,
          ),
        );
      return new Set(rows.map((row) => row.id));
    });
    const greekSigma = await manager().employees.list(q({ q: 'σ', limit: 50, offset: 0 }));
    expect(greekSigma.items.some((item) => item.id === finalSigma.employeeId)).toBe(
      databaseMatches.has(finalSigma.employeeId),
    );
    const exactSubstringMatches = await inTx(w, async (tx) => {
      const rows = await tx
        .select({ id: employees.id })
        .from(employees)
        .where(
          and(
            eq(employees.tenantId, w.scope.tenantId),
            eq(employees.organizationId, w.scope.organizationId),
            eq(employees.id, exactSubstring.employeeId),
            sql`${employees.legalName} ILIKE ${'%ΩΣ%'}`,
          ),
        );
      return rows.length > 0;
    });
    const greekSubstring = await manager().employees.list(q({ q: 'ΩΣ', limit: 50, offset: 0 }));
    expect(greekSubstring.items.some((item) => item.id === exactSubstring.employeeId)).toBe(
      exactSubstringMatches,
    );

    // The completeness filter follows the same reach: M's own record and the three direct reports (R1, R2 and T6)
    // make the four incomplete rows; the exited report and the two strangers are not reachable.
    const incomplete = await manager().employees.list(
      q({ incomplete: 'true', limit: 50, offset: 0 }),
    );
    expect(incomplete.items.map((i) => i.id).sort()).toEqual(
      [E.me.employeeId, E.r1.employeeId, E.r2.employeeId, E.t6.employeeId].sort(),
    );
    expect(incomplete.total).toBe(4);

    // Positive control: all grants find the stranger by its number.
    const byNumberAll = await hr().employees.list(
      q({ q: await employeeNoOf(E.sx.employeeId), limit: 50, offset: 0 }),
    );
    expect(byNumberAll.items.map((i) => i.id)).toEqual([E.sx.employeeId]);
    expect(byNumberAll.total).toBe(1);
  });

  it("T5 a manager reads a direct report's position and manager history", async () => {
    const positions = await manager().positionRows.list(E.r1.employeeId);
    expect(positions).toHaveLength(1);
    expect(positions[0]).toMatchObject({
      employeeId: E.r1.employeeId,
      positionTitle: 'Surveyor',
    });
    const history = await manager().managerRows.list(E.r1.employeeId);
    expect(history.map((r) => r.managerEmployeeId)).toEqual(
      expect.arrayContaining([E.me.employeeId, E.r2.employeeId, E.h.employeeId]),
    );
    await expect(manager().managerRows.list(E.s.employeeId)).rejects.toMatchObject({ status: 404 });
  });

  it('T6 the reach ends with the assignment', async () => {
    const m = manager();
    const t6 = E.t6.employeeId;
    await expect(m.managerRows.list(t6)).resolves.not.toHaveLength(0);

    const row = (await hr().managerRows.list(t6)).find(
      (r) => r.managerEmployeeId === E.me.employeeId,
    );
    if (row === undefined) throw new Error('the t6 manager row is missing');
    await hr().managerRows.end(t6, row.id, {
      expectedVersion: row.version,
      effectiveTo: addDays(today, -1),
      endReason: 'Moved to another team',
    });

    // The employee is still active, yet the ended assignment no longer reaches their structure reads.
    await expect(m.managerRows.list(t6)).rejects.toMatchObject({ status: 404 });

    const afterEnd = await hr().employees.get(t6);
    if (afterEnd.version === undefined) throw new Error('the t6 record must carry its version');
    const suspended = await hr().employees.suspend(t6, {
      expectedVersion: afterEnd.version,
      reason: 'Investigation',
    });
    expect(suspended.status).toBe('suspended');
    await expect(m.employees.get(t6)).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found' },
    });
    // Positive control: all still reads the record.
    expect((await hr().employees.get(t6)).employeeNo).toBe(await employeeNoOf(t6));
  });

  it('T7 HR with all still reads everyone', async () => {
    const dto = await hr().employees.get(E.s.employeeId);
    expect(dto).toMatchObject({
      id: E.s.employeeId,
      employeeNo: await employeeNoOf(E.s.employeeId),
      status: 'suspended',
    });
  });

  it('T8 the line manager route and its nested refs follow the same rule', async () => {
    const m = manager();
    const line = await m.read.lineManager(E.r1.employeeId, today);
    expect(line).toMatchObject({
      source: 'manager',
      userId: userIdOf('me'),
      manager: {
        id: E.me.employeeId,
        employeeNo: await employeeNoOf(E.me.employeeId),
        userId: userIdOf('me'),
      },
    });

    // Ruling 7: on a past day the route answers with that day's line manager, yet a caller admitted only by the
    // team reach gets no login id there. The stranger H stays hidden; R2, today's direct report, keeps the
    // eligible number and still hides the login id.
    const strangerDay = await m.read.lineManager(E.r1.employeeId, H_DAY);
    expect(strangerDay).toMatchObject({
      source: 'manager',
      userId: null,
      manager: {
        id: E.h.employeeId,
        displayName: 'Hana History',
        employeeNo: '',
        userId: null,
      },
    });
    const reportDay = await m.read.lineManager(E.r1.employeeId, R2_DAY);
    expect(reportDay).toMatchObject({
      source: 'manager',
      userId: null,
      manager: {
        id: E.r2.employeeId,
        employeeNo: await employeeNoOf(E.r2.employeeId),
        userId: null,
      },
    });

    // Positive controls on the same endpoint and days: the legacy own and all reach keep the historical login id.
    const selfReader = buildServices(
      w,
      fakeCaller(w, new Map<string, Scope>([['employee.read', 'own']]), userIdOf('r1')),
    );
    expect(await selfReader.read.lineManager(E.r1.employeeId, H_DAY)).toMatchObject({
      source: 'manager',
      userId: userIdOf('h'),
    });
    expect(await selfReader.read.lineManager(E.r1.employeeId, R2_DAY)).toMatchObject({
      source: 'manager',
      userId: userIdOf('r2'),
    });
    expect(await hr().read.lineManager(E.r1.employeeId, H_DAY)).toMatchObject({
      source: 'manager',
      userId: userIdOf('h'),
      manager: {
        id: E.h.employeeId,
        employeeNo: await employeeNoOf(E.h.employeeId),
        userId: userIdOf('h'),
      },
    });
    expect(await hr().read.lineManager(E.r1.employeeId, R2_DAY)).toMatchObject({
      source: 'manager',
      userId: userIdOf('r2'),
    });

    // Another staff member with own only and no reports gets nothing of the suspended stranger.
    const ownOnly = buildServices(
      w,
      fakeCaller(w, new Map<string, Scope>([['employee.read', 'own']]), userIdOf('s')),
    );
    await expect(ownOnly.read.lineManager(E.r2.employeeId, today)).rejects.toMatchObject({
      status: 404,
    });

    // Rulings 5 and 7: the nested ref of a direct report shows the eligible employee number through the team
    // reach, but its login id is suppressed for a newly admitted team reader; a stranger's ref stays hidden.
    const history = await m.managerRows.list(E.r1.employeeId);
    const rowOf = (managerEmployeeId: string) =>
      history.find((r) => r.managerEmployeeId === managerEmployeeId);

    expect(rowOf(E.me.employeeId)?.manager).toMatchObject({
      id: E.me.employeeId,
      employeeNo: await employeeNoOf(E.me.employeeId),
      userId: userIdOf('me'),
    });
    expect(rowOf(E.r2.employeeId)?.manager).toMatchObject({
      id: E.r2.employeeId,
      employeeNo: await employeeNoOf(E.r2.employeeId),
      userId: null,
    });
    expect(rowOf(E.h.employeeId)?.manager).toMatchObject({
      id: E.h.employeeId,
      displayName: 'Hana History',
      employeeNo: '',
      userId: null,
    });

    // The all grant keeps its existing control over both fields of every nested ref.
    const allHistory = await hr().managerRows.list(E.r1.employeeId);
    const allRowOf = (managerEmployeeId: string) =>
      allHistory.find((r) => r.managerEmployeeId === managerEmployeeId);
    expect(allRowOf(E.r2.employeeId)?.manager).toMatchObject({
      employeeNo: await employeeNoOf(E.r2.employeeId),
      userId: userIdOf('r2'),
    });
    expect(allRowOf(E.h.employeeId)?.manager).toMatchObject({
      employeeNo: await employeeNoOf(E.h.employeeId),
      userId: userIdOf('h'),
    });

    // The department-head fallback of the same route (H03): a direct report whose manager had no login on a past
    // day answers with the head of their access department. The team reader gets the answer, not the head's login
    // id; the all grant keeps it.
    const head = await addEmployee(w, { withLogin: true, legalName: 'Hana Fallback Head' });
    if (head.userId === null) throw new Error('the fallback head must have a login');
    const fallbackDept = await addDepartment(w, 'T8 fallback', head.userId);
    const fallback = await addEmployee(w, { withLogin: true, departmentId: fallbackDept });
    await addManagerRow(w, fallback.employeeId, E.sx.employeeId, '2022-01-01', '2022-12-31');
    await addManagerRow(w, fallback.employeeId, E.me.employeeId, today);
    const fallbackDay = '2022-06-15';
    expect(await manager().read.lineManager(fallback.employeeId, fallbackDay)).toMatchObject({
      source: 'department_head',
      userId: null,
      manager: {
        id: head.employeeId,
        displayName: 'Hana Fallback Head',
        employeeNo: '',
        userId: null,
      },
    });
    expect(await hr().read.lineManager(fallback.employeeId, fallbackDay)).toMatchObject({
      source: 'department_head',
      userId: head.userId,
      manager: {
        id: head.employeeId,
        employeeNo: await employeeNoOf(head.employeeId),
        userId: head.userId,
      },
    });
  });
});

async function replaceManagerAssignmentToday(
  employeeId: string,
  oldAssignmentId: string,
  newManagerEmployeeId: string,
): Promise<void> {
  await exec(
    w,
    sql`UPDATE app.employee_manager_assignments
        SET effective_to = ${addDays(today, -1)}, end_reason = 'REPLACED DURING CONCURRENT READ'
        WHERE id = ${oldAssignmentId}`,
  );
  await addManagerRow(w, employeeId, newManagerEmployeeId, today);
}

async function runWithPausedManagerLookup<T>(
  userId: string,
  startRead: (services: ReturnType<typeof buildServices>) => Promise<T>,
  whilePaused: () => Promise<void>,
): Promise<T> {
  let signalLookup!: () => void;
  const lookupReady = new Promise<void>((resolve) => {
    signalLookup = resolve;
  });
  let allowLookup!: () => void;
  const continueLookup = new Promise<void>((resolve) => {
    allowLookup = resolve;
  });
  const pausedServices = buildServices(
    {
      ...w,
      db: dbPausingBeforeManagerHistory(
        w.db,
        employeeManagerAssignments,
        signalLookup,
        continueLookup,
      ),
    },
    fakeCaller(w, new Map<string, Scope>(MANAGER_GRANTS), userId),
  );
  const response = startRead(pausedServices);
  await lookupReady;
  try {
    await whilePaused();
  } finally {
    allowLookup();
  }
  return await response;
}

/** A real database query that pauses after its first SELECT result has been read. */
function dbPausingAfterFirstSelect(
  db: Db,
  queryReady: () => void,
  continueQuery: Promise<void>,
): Db {
  let paused = false;
  const wrapBuilder = (builder: object): object =>
    new Proxy(builder, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (property === 'then' && typeof value === 'function') {
          return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
            const then = value as (...args: unknown[]) => unknown;
            return then.call(
              target,
              (result: unknown) => {
                if (paused) return resolve(result);
                paused = true;
                queryReady();
                return continueQuery.then(() => resolve(result));
              },
              reject,
            );
          };
        }
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => wrapBuilder(method.apply(target, args) as object);
      },
    });
  const wrapTx = (tx: Parameters<Parameters<Db['transaction']>[0]>[0]) =>
    new Proxy(tx, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if ((property === 'select' || property === 'with') && typeof value === 'function') {
          const method = value as (...args: unknown[]) => object;
          return (...args: unknown[]) => wrapBuilder(method.apply(target, args));
        }
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => method.apply(target, args);
      },
    });
  return new Proxy(db, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property === 'transaction' && typeof value === 'function') {
        const method = value as (...args: unknown[]) => unknown;
        return (
          run: (tx: Parameters<Parameters<Db['transaction']>[0]>[0]) => Promise<unknown>,
          ...args: unknown[]
        ) =>
          method.call(
            target,
            (tx: Parameters<Parameters<Db['transaction']>[0]>[0]) => run(wrapTx(tx)),
            ...args,
          );
      }
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => method.apply(target, args);
    },
  });
}

describe('concurrent manager-assignment replacement during reads', () => {
  it('keeps the scoped count and page on one SQL snapshot when reach changes', async () => {
    const oldManager = await addEmployee(w, {
      withLogin: true,
      legalName: 'Race Count Old Manager',
    });
    const newManager = await addEmployee(w, {
      withLogin: true,
      legalName: 'Race Count New Manager',
    });
    const report = await addEmployee(w, {
      withLogin: true,
      status: 'active',
      legalName: 'Race Count Protected Row',
    });
    const assignmentId = await addManagerRow(
      w,
      report.employeeId,
      oldManager.employeeId,
      addDays(today, -30),
    );
    const query = ListEmployeesQuerySchema.parse({
      q: await employeeNoOf(report.employeeId),
      limit: 1,
      offset: 0,
    });
    let signalQuery!: () => void;
    const queryReady = new Promise<void>((resolve) => {
      signalQuery = resolve;
    });
    let continueQuery!: () => void;
    const queryGate = new Promise<void>((resolve) => {
      continueQuery = resolve;
    });
    const services = buildServices(
      {
        ...w,
        db: dbPausingAfterFirstSelect(w.db, signalQuery, queryGate),
      },
      fakeCaller(w, new Map<string, Scope>(MANAGER_GRANTS), oldManager.userId!),
    );
    const response = services.employees.list(query);
    await queryReady;
    try {
      await replaceManagerAssignmentToday(report.employeeId, assignmentId, newManager.employeeId);
    } finally {
      continueQuery();
    }
    const page = await response;
    expect(page).toEqual({ items: [], total: 0 });
  }, 30_000);

  it('returns 404 on detail for a suspended report when manager assignment is replaced during read', async () => {
    const oldManager = await addEmployee(w, { withLogin: true, legalName: 'Race Old Manager' });
    const newManager = await addEmployee(w, { withLogin: true, legalName: 'Race New Manager' });
    const report = await addEmployee(w, {
      withLogin: true,
      status: 'suspended',
      legalName: 'Race Suspended Detail',
    });
    const assignmentId = await addManagerRow(
      w,
      report.employeeId,
      oldManager.employeeId,
      addDays(today, -30),
    );

    const response = runWithPausedManagerLookup(
      oldManager.userId!,
      (s) => s.employees.get(report.employeeId),
      () => replaceManagerAssignmentToday(report.employeeId, assignmentId, newManager.employeeId),
    );

    await expect(response).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found' },
    });
  }, 30_000);

  it('returns 404 on detail when an active report is suspended and reassigned during read', async () => {
    const oldManager = await addEmployee(w, { withLogin: true, legalName: 'Race Status Old Mgr' });
    const newManager = await addEmployee(w, { withLogin: true, legalName: 'Race Status New Mgr' });
    const report = await addEmployee(w, {
      withLogin: true,
      status: 'active',
      legalName: 'Race Concurrent Suspend',
    });
    const assignmentId = await addManagerRow(
      w,
      report.employeeId,
      oldManager.employeeId,
      addDays(today, -30),
    );

    const response = runWithPausedManagerLookup(
      oldManager.userId!,
      (s) => s.employees.get(report.employeeId),
      async () => {
        await replaceManagerAssignmentToday(report.employeeId, assignmentId, newManager.employeeId);
        await exec(
          w,
          sql`UPDATE app.employees
              SET status = 'suspended', suspend_reason = 'CONCURRENT SUSPENSION'
              WHERE id = ${report.employeeId}`,
        );
      },
    );

    await expect(response).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found' },
    });
  }, 30_000);

  it('keeps active directory detail access without disclosing protected fields after reassignment', async () => {
    const oldManager = await addEmployee(w, { withLogin: true, legalName: 'Race Dir Old Manager' });
    const newManager = await addEmployee(w, { withLogin: true, legalName: 'Race Dir New Manager' });
    const report = await addEmployee(w, {
      withLogin: true,
      status: 'active',
      legalName: 'Race Active Detail',
    });
    const assignmentId = await addManagerRow(
      w,
      report.employeeId,
      oldManager.employeeId,
      addDays(today, -30),
    );

    const dto = await runWithPausedManagerLookup(
      oldManager.userId!,
      (s) => s.employees.get(report.employeeId),
      () => replaceManagerAssignmentToday(report.employeeId, assignmentId, newManager.employeeId),
    );

    expect(dto).toMatchObject({
      id: report.employeeId,
      legalName: 'Race Active Detail',
      manager: {
        id: newManager.employeeId,
        displayName: 'Race Dir New Manager',
        employeeNo: '',
        userId: null,
      },
    });
    for (const key of [
      'employeeNo',
      'userId',
      'workEmail',
      'workPhone',
      'employmentType',
      'status',
      'joinDate',
      'loginActive',
      'departmentMismatch',
      'version',
      'updatedAt',
      'gender',
      'dateOfBirth',
      'identifiers',
    ]) {
      expect(dto).not.toHaveProperty(key);
    }
  }, 30_000);

  it('omits suspended rows, preserves active directory rows, and keeps count/filter correctness in list', async () => {
    const q = (query: Record<string, unknown>) => ListEmployeesQuerySchema.parse(query);
    const oldManager = await addEmployee(w, { withLogin: true, legalName: 'Race List Old Mgr' });
    const newManager = await addEmployee(w, { withLogin: true, legalName: 'Race List New Mgr' });
    const tag = 'ListRaceTag';
    const suspendedReport = await addEmployee(w, {
      withLogin: true,
      status: 'suspended',
      legalName: `AAA ${tag} Suspended`,
    });
    const activeReport = await addEmployee(w, {
      withLogin: true,
      status: 'active',
      legalName: `BBB ${tag} Active`,
    });
    const suspendedAssignment = await addManagerRow(
      w,
      suspendedReport.employeeId,
      oldManager.employeeId,
      addDays(today, -30),
    );
    const activeAssignment = await addManagerRow(
      w,
      activeReport.employeeId,
      oldManager.employeeId,
      addDays(today, -30),
    );

    // 1. Directory list with limit=1 shifts activeReport onto page 1 and omits suspendedReport from items & total.
    const page = await runWithPausedManagerLookup(
      oldManager.userId!,
      (s) => s.employees.list(q({ q: tag, limit: 1, offset: 0 })),
      async () => {
        await replaceManagerAssignmentToday(
          suspendedReport.employeeId,
          suspendedAssignment,
          newManager.employeeId,
        );
        await replaceManagerAssignmentToday(
          activeReport.employeeId,
          activeAssignment,
          newManager.employeeId,
        );
      },
    );
    expect(page.total).toBe(1);
    expect(page.items.map((i) => i.id)).toEqual([activeReport.employeeId]);
    expect(page.items[0]).toMatchObject({
      id: activeReport.employeeId,
      manager: {
        id: newManager.employeeId,
        displayName: 'Race List New Mgr',
        employeeNo: '',
        userId: null,
      },
    });
    expect(page.items[0]).not.toHaveProperty('status');
    expect(page.items[0]).not.toHaveProperty('employeeNo');
    expect(page.items[0]).not.toHaveProperty('userId');
    expect(page.items[0]).not.toHaveProperty('recordComplete');

    // 2. Protected employeeNo and incomplete filters cannot act as a post-revocation oracle.
    const oracleTarget = await addEmployee(w, {
      withLogin: true,
      status: 'active',
      legalName: 'Oracle Filter Target',
    });
    const oracleAssignment = await addManagerRow(
      w,
      oracleTarget.employeeId,
      oldManager.employeeId,
      addDays(today, -30),
    );
    const oracleNo = await employeeNoOf(oracleTarget.employeeId);
    const byNo = await runWithPausedManagerLookup(
      oldManager.userId!,
      (s) => s.employees.list(q({ q: oracleNo, limit: 50, offset: 0 })),
      () =>
        replaceManagerAssignmentToday(
          oracleTarget.employeeId,
          oracleAssignment,
          newManager.employeeId,
        ),
    );
    expect(byNo).toEqual({ items: [], total: 0 });

    const incompleteTarget = await addEmployee(w, {
      withLogin: true,
      status: 'active',
      legalName: 'Incomplete Filter Target',
    });
    const incompleteAssignment = await addManagerRow(
      w,
      incompleteTarget.employeeId,
      oldManager.employeeId,
      addDays(today, -30),
    );
    const byIncomplete = await runWithPausedManagerLookup(
      oldManager.userId!,
      (s) => s.employees.list(q({ incomplete: 'true', limit: 50, offset: 0 })),
      () =>
        replaceManagerAssignmentToday(
          incompleteTarget.employeeId,
          incompleteAssignment,
          newManager.employeeId,
        ),
    );
    // oldManager's own record is also incomplete, so only oldManager remains reachable.
    expect(byIncomplete.items.map((i) => i.id)).toEqual([oldManager.employeeId]);
    expect(byIncomplete.total).toBe(1);
  }, 30_000);
});
