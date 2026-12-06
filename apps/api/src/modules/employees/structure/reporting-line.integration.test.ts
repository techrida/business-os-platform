// Integration test of the reporting line (P7 unit H03, tests L1 to L9): ReportingLineService on a real Postgres.
// Real: migrations, bos_app queries, the service. Fixed days are passed in; "today" is never read here.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/structure/reporting-line.integration.test.ts
import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';

import { ReportingLineService } from './reporting-line.service';
import {
  addDays,
  addDepartment,
  addEmployee,
  addLogin,
  addManagerRow,
  addPosition,
  addPositionRow,
  closeStructureWorld,
  createStructureWorld,
  inTx,
  setHead,
  type StructureWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const DAY = '2026-06-15';
let w: StructureWorld;
const line = new ReportingLineService();

const lineManagerFor = (employeeId: string, day = DAY) =>
  inTx(w, (tx) => line.lineManagerFor(tx, w.scope, employeeId, day));

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
});

afterAll(async () => {
  await closeStructureWorld(w);
});

describe('lineManagerFor', () => {
  it('L1 gives the functional manager with an active login', async () => {
    const m = await addEmployee(w, { withLogin: true });
    const e = await addEmployee(w, { withLogin: true });
    await addManagerRow(w, e.employeeId, m.employeeId, addDays(DAY, -1));
    await expect(lineManagerFor(e.employeeId)).resolves.toEqual({
      userId: m.userId,
      source: 'manager',
      managerEmployeeId: m.employeeId,
    });
  });

  it('L2 skips a manager with no login and gives the department head', async () => {
    const head = await addLogin(w);
    const dept = await addDepartment(w, 'Site works', head);
    const m = await addEmployee(w);
    const e = await addEmployee(w, { withLogin: true, departmentId: dept });
    await addManagerRow(w, e.employeeId, m.employeeId, addDays(DAY, -30));
    await expect(lineManagerFor(e.employeeId)).resolves.toEqual({
      userId: head,
      source: 'department_head',
      managerEmployeeId: null,
    });
  });

  it('L3 skips a manager whose login is inactive', async () => {
    const head = await addLogin(w);
    const dept = await addDepartment(w, 'Design', head);
    const m = await addEmployee(w, { withLogin: true, loginStatus: 'inactive' });
    const e = await addEmployee(w, { withLogin: true, departmentId: dept });
    await addManagerRow(w, e.employeeId, m.employeeId, addDays(DAY, -30));
    await expect(lineManagerFor(e.employeeId)).resolves.toEqual({
      userId: head,
      source: 'department_head',
      managerEmployeeId: null,
    });
  });

  it("L4 an employee without a login uses the primary position's department", async () => {
    const head = await addLogin(w);
    const dept = await addDepartment(w, 'Workshop', head);
    const e = await addEmployee(w);
    await addPositionRow(w, e.employeeId, await addPosition(w, dept), addDays(DAY, -10));
    await expect(lineManagerFor(e.employeeId)).resolves.toEqual({
      userId: head,
      source: 'department_head',
      managerEmployeeId: null,
    });
  });

  it('L5 a head is never their own line manager', async () => {
    const dept = await addDepartment(w, 'Accounts');
    const headLogin = await addLogin(w, { departmentId: dept });
    await setHead(w, dept, headLogin);
    const e = await addEmployee(w, { userId: headLogin });
    await expect(lineManagerFor(e.employeeId)).resolves.toEqual({
      userId: null,
      source: 'none',
      managerEmployeeId: null,
    });
  });

  it('L6 gives none when there is nobody', async () => {
    const e = await addEmployee(w);
    await expect(lineManagerFor(e.employeeId)).resolves.toEqual({
      userId: null,
      source: 'none',
      managerEmployeeId: null,
    });
  });

  it('L7 reads a future row on its own day only', async () => {
    const m = await addEmployee(w, { withLogin: true });
    const e = await addEmployee(w, { withLogin: true });
    const tomorrow = addDays(DAY, 1);
    await addManagerRow(w, e.employeeId, m.employeeId, tomorrow);
    expect((await lineManagerFor(e.employeeId)).source).toBe('none');
    await expect(lineManagerFor(e.employeeId, tomorrow)).resolves.toEqual({
      userId: m.userId,
      source: 'manager',
      managerEmployeeId: m.employeeId,
    });
  });
});

describe('lineManagerForUser', () => {
  it('L8 lineManagerForUser works for a login with and without an employee row', async () => {
    const m = await addEmployee(w, { withLogin: true });
    const e = await addEmployee(w, { withLogin: true });
    await addManagerRow(w, e.employeeId, m.employeeId, addDays(DAY, -5));
    const forUser = (userId: string) =>
      inTx(w, (tx) => line.lineManagerForUser(tx, w.scope, userId, DAY));
    await expect(forUser(e.userId!)).resolves.toEqual(await lineManagerFor(e.employeeId));
    expect((await forUser(e.userId!)).source).toBe('manager');

    const head = await addLogin(w);
    const dept = await addDepartment(w, 'Sales', head);
    const noRow = await addLogin(w, { departmentId: dept });
    await expect(forUser(noRow)).resolves.toEqual({
      userId: head,
      source: 'department_head',
      managerEmployeeId: null,
    });

    const nobody = await addLogin(w);
    await expect(forUser(nobody)).resolves.toEqual({
      userId: null,
      source: 'none',
      managerEmployeeId: null,
    });
  });
});

describe('directReportsOf', () => {
  it('L9 directReportsOf lists live direct reports on the day', async () => {
    const m = await addEmployee(w, { withLogin: true });
    const e1 = await addEmployee(w);
    const e2 = await addEmployee(w, { status: 'exited' });
    const e3 = await addEmployee(w);
    await addManagerRow(w, e1.employeeId, m.employeeId, addDays(DAY, -20));
    await addManagerRow(w, e2.employeeId, m.employeeId, addDays(DAY, -20));
    await addManagerRow(w, e3.employeeId, m.employeeId, addDays(DAY, 30));
    await expect(
      inTx(w, (tx) => line.directReportsOf(tx, w.scope, m.employeeId, DAY)),
    ).resolves.toEqual([e1.employeeId]);
  });
});
