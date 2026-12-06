// Integration test of the structure and gaps reads (P7 unit H03, tests S1 to S5): StructureReadService on a real
// Postgres, and the route grants read from the controller metadata. Faked: the caller.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/structure/structure-read.integration.test.ts
import 'reflect-metadata';

import { StructureDtoSchema, type PeopleGapDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { PeopleStructureController } from './people-structure.controller';
import {
  addDays,
  addDepartment,
  addEmployee,
  addLogin,
  addManagerRow,
  addPosition,
  addPositionRow,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  fakeCaller,
  HR_GRANTS,
  setHead,
  type StructureWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
const today = () => kathmanduDateString(new Date());
const read = () => buildServices(w, fakeCaller(w, HR_GRANTS)).read;

/** The gap kinds listed for one employee, in list order. */
const kindsOf = (gaps: PeopleGapDto[], employeeId: string) =>
  gaps.filter((g) => g.employee?.id === employeeId).map((g) => g.kind);

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
});

afterAll(async () => {
  await closeStructureWorld(w);
});

describe('structure', () => {
  it('S1 structure lists active people with position, department and manager, and marks heads', async () => {
    const dept = await addDepartment(w, 'Head office');
    const boss = await addEmployee(w, {
      withLogin: true,
      departmentId: dept,
      legalName: 'Bo Ssman',
    });
    await setHead(w, dept, boss.userId!);
    const e = await addEmployee(w, { legalName: 'Ida Worker' });
    await addPositionRow(
      w,
      e.employeeId,
      await addPosition(w, dept, 'Clerk'),
      addDays(today(), -5),
    );
    await addManagerRow(w, e.employeeId, boss.employeeId, addDays(today(), -5));
    const onboarding = await addEmployee(w, { status: 'onboarding' });

    const chart = StructureDtoSchema.parse(await read().structure(undefined));
    expect(chart.on).toBe(today());
    const node = (id: string) => chart.nodes.find((n) => n.employee.id === id);
    expect(node(boss.employeeId)).toMatchObject({
      isDepartmentHead: true,
      departmentName: 'Head office',
      positionTitle: null,
      managerEmployeeId: null,
    });
    expect(node(e.employeeId)).toMatchObject({
      isDepartmentHead: false,
      departmentName: 'Head office',
      positionTitle: 'Clerk',
      managerEmployeeId: boss.employeeId,
    });
    expect(node(onboarding.employeeId)).toBeUndefined();
  });
});

describe('gaps', () => {
  it('S2 gaps lists no_manager, no_position and incomplete_record', async () => {
    const e = await addEmployee(w);
    const { gaps } = await read().gaps();
    expect(kindsOf(gaps, e.employeeId)).toEqual(['no_manager', 'no_position', 'incomplete_record']);
    expect(gaps.find((g) => g.employee?.id === e.employeeId)?.detail).toBe(
      `No functional manager on ${today()}`,
    );
  });

  it('S3 gaps lists department_mismatch and never writes user_entities', async () => {
    const d1 = await addDepartment(w, 'Access side');
    const d2 = await addDepartment(w, 'Position side');
    const e = await addEmployee(w, { withLogin: true, departmentId: d1 });
    await addPositionRow(w, e.employeeId, await addPosition(w, d2), addDays(today(), -1));
    const { gaps } = await read().gaps();
    const mismatch = gaps.find(
      (g) => g.employee?.id === e.employeeId && g.kind === 'department_mismatch',
    );
    expect(mismatch?.detail).toBe('The position is in Position side; access uses Access side');
    const { rows } = await w.ownerPool.query<{ department_id: string | null }>(
      `SELECT department_id FROM app.user_entities WHERE user_id = $1 AND organization_id = $2`,
      [e.userId, w.scope.organizationId],
    );
    expect(rows[0]?.department_id).toBe(d1);
  });

  it('S4 gaps lists exited_with_login and login_deactivated', async () => {
    const exited = await addEmployee(w, { withLogin: true, status: 'exited' });
    const rehiredLogin = await addLogin(w);
    const rehiredOld = await addEmployee(w, { userId: rehiredLogin, status: 'exited' });
    await addEmployee(w, { userId: rehiredLogin });
    const deactivated = await addEmployee(w, { withLogin: true, loginStatus: 'inactive' });
    const { gaps } = await read().gaps();
    expect(kindsOf(gaps, exited.employeeId)).toEqual(['exited_with_login']);
    expect(kindsOf(gaps, rehiredOld.employeeId)).toEqual([]);
    expect(kindsOf(gaps, deactivated.employeeId)).toContain('login_deactivated');
  });

  it('S5 gaps needs people.structure.manage', () => {
    const can = (method: keyof PeopleStructureController) =>
      Reflect.getMetadata(CAN_KEY, PeopleStructureController.prototype[method]) as string;
    expect(can('gaps')).toBe('people.structure.manage');
    expect(can('structure')).toBe('employee.directory.read');
  });
});
