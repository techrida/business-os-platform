// Integration test of the H02 reads filled by the reporting line (P7 unit H03, tests E1 to E4): EmployeesService
// toDto and list, and GET /v1/me/employee, on a real Postgres. Real: migrations, the services, the request store
// binding of MyEmployeeController. Faked: the caller of the services, the HTTP request.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/structure/employees-structure-fields.integration.test.ts
import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { MyEmployeeDtoSchema, type Permission, type Scope } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { FieldKeyring } from '../../../platform/config/config';
import { FieldCipher } from '../../../platform/crypto/field-cipher';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { MyEmployeeController } from '../../me/my-employee.controller';
import { EmployeeBankAccountsService } from '../employee-bank-accounts.service';
import { EmployeesCaller } from '../employees.caller';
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
  fakeCaller,
  HR_GRANTS,
  inTx,
  type StructureWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
const today = () => kathmanduDateString(new Date());
const hr = () => buildServices(w, fakeCaller(w, HR_GRANTS));

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
});

afterAll(async () => {
  await closeStructureWorld(w);
});

describe('employee reads', () => {
  it('E1 toDto fills position title, department from the position, and manager', async () => {
    const access = await addDepartment(w, 'Access dept');
    const posDept = await addDepartment(w, 'Position dept');
    const m = await addEmployee(w, { legalName: 'Manny Jerr' });
    const e = await addEmployee(w, { withLogin: true, departmentId: access });
    await addPositionRow(
      w,
      e.employeeId,
      await addPosition(w, posDept, 'Estimator'),
      addDays(today(), -2),
    );
    await addManagerRow(w, e.employeeId, m.employeeId, addDays(today(), -2));
    const dto = await hr().employees.get(e.employeeId);
    expect(dto).toMatchObject({
      positionTitle: 'Estimator',
      departmentId: posDept,
      departmentName: 'Position dept',
      manager: { id: m.employeeId, displayName: 'Manny Jerr' },
    });
  });

  it('E2 departmentMismatch is true only when the position department differs from the access department', async () => {
    const d1 = await addDepartment(w, 'Same side');
    const d2 = await addDepartment(w, 'Other side');
    const same = await addEmployee(w, { withLogin: true, departmentId: d1 });
    await addPositionRow(w, same.employeeId, await addPosition(w, d1), addDays(today(), -1));
    const differs = await addEmployee(w, { withLogin: true, departmentId: d1 });
    await addPositionRow(w, differs.employeeId, await addPosition(w, d2), addDays(today(), -1));
    const noLogin = await addEmployee(w);
    await addPositionRow(w, noLogin.employeeId, await addPosition(w, d2), addDays(today(), -1));
    const noPosition = await addEmployee(w, { withLogin: true, departmentId: d1 });

    const mismatch = async (id: string) => (await hr().employees.get(id)).departmentMismatch;
    expect(await mismatch(same.employeeId)).toBe(false);
    expect(await mismatch(differs.employeeId)).toBe(true);
    expect(await mismatch(noLogin.employeeId)).toBe(false);
    expect(await mismatch(noPosition.employeeId)).toBe(false);
  });

  it('E3 the positionId and managerEmployeeId filters return the matching people', async () => {
    const dept = await addDepartment(w, 'Filters');
    const positionId = await addPosition(w, dept, 'Filter clerk');
    const m = await addEmployee(w);
    const holder = await addEmployee(w);
    const futureHolder = await addEmployee(w);
    await addPositionRow(w, holder.employeeId, positionId, addDays(today(), -1));
    await addPositionRow(w, futureHolder.employeeId, positionId, addDays(today(), 10));
    const report = await addEmployee(w);
    await addManagerRow(w, report.employeeId, m.employeeId, addDays(today(), -1));

    const byPosition = await hr().employees.list({ positionId, limit: 50, offset: 0 });
    expect(byPosition.items.map((i) => i.id)).toEqual([holder.employeeId]);
    expect(byPosition.total).toBe(1);
    expect(byPosition.items[0]?.positionTitle).toBe('Filter clerk');

    const byManager = await hr().employees.list({
      managerEmployeeId: m.employeeId,
      limit: 50,
      offset: 0,
    });
    expect(byManager.items.map((i) => i.id)).toEqual([report.employeeId]);
    expect(byManager.items[0]?.manager?.id).toBe(m.employeeId);
  });

  it('E4 GET v1/me/employee carries the line manager and the direct report count', async () => {
    const boss = await addEmployee(w, { withLogin: true, legalName: 'Bossy McBossface' });
    const me = await addEmployee(w, { withLogin: true });
    await addManagerRow(w, me.employeeId, boss.employeeId, addDays(today(), -3));
    const r1 = await addEmployee(w);
    const r2 = await addEmployee(w);
    await addManagerRow(w, r1.employeeId, me.employeeId, addDays(today(), -3));
    await addManagerRow(w, r2.employeeId, me.employeeId, addDays(today(), -3));

    const caller = new EmployeesCaller();
    const services = buildServices(w, caller);
    const audit = new AuditService(w.db);
    const cipher = new FieldCipher(
      new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]])),
    );
    const controller = new MyEmployeeController(
      w.db,
      services.employees,
      new EmployeeBankAccountsService(w.db, caller, cipher, audit, services.employees),
      services.read,
      services.line,
    );
    const grants: [Permission, Scope][] = [['employee.read', 'own']];
    const p: Principal = {
      userId: me.userId!,
      zitadelUserId: `z-${me.userId!}`,
      ...w.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: w.idpOrgId,
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map(grants),
    };
    const answer = await runWithRequestStore('it-structure-fields', () => {
      bindIdentity({
        tenantId: p.tenantId,
        organizationId: p.organizationId,
        orgKind: p.orgKind,
        partyId: p.partyId,
        idpOrgId: p.idpOrgId,
        userId: p.zitadelUserId,
        roles: p.roles,
        departmentId: p.departmentId,
        tokenExp: Math.floor(Date.now() / 1000) + 300,
      });
      bindPrincipal(p);
      return controller.get();
    });
    const parsed = MyEmployeeDtoSchema.parse(answer);
    expect(parsed.lineManager).toMatchObject({
      source: 'manager',
      userId: boss.userId,
      manager: { id: boss.employeeId, displayName: 'Bossy McBossface' },
      on: today(),
    });
    expect(parsed.directReportCount).toBe(2);
    // The read helper agrees with the route.
    await expect(
      inTx(w, (tx) => services.line.directReportsOf(tx, w.scope, me.employeeId, today())),
    ).resolves.toHaveLength(2);
  });

  it('E5 a directory-only caller gets no employee number or login id in nested refs (PPL-L34)', async () => {
    const m = await addEmployee(w, { withLogin: true, legalName: 'Nora Number' });
    const me = await addEmployee(w, { withLogin: true });
    await addManagerRow(w, me.employeeId, m.employeeId, addDays(today(), -1));
    const directoryOnly = buildServices(
      w,
      fakeCaller(w, new Map([['employee.directory.read', 'all']])),
    );
    const own = buildServices(
      w,
      fakeCaller(
        w,
        new Map([
          ['employee.directory.read', 'all'],
          ['employee.read', 'own'],
        ]),
        me.userId!,
      ),
    );

    const hidden = { id: m.employeeId, displayName: 'Nora Number', employeeNo: '', userId: null };
    expect((await directoryOnly.employees.get(me.employeeId)).manager).toEqual(hidden);
    const listed = await directoryOnly.employees.list({
      managerEmployeeId: m.employeeId,
      limit: 50,
      offset: 0,
    });
    expect(listed.items[0]?.manager).toEqual(hidden);
    const chart = await directoryOnly.read.structure(undefined);
    expect(chart.nodes.find((n) => n.employee.id === m.employeeId)?.employee).toEqual(hidden);
    expect(JSON.stringify(chart.nodes.map((n) => n.employee)).includes(m.userId!)).toBe(false);

    // An own grant reaches the caller's own ref only.
    const ownChart = await own.read.structure(undefined);
    expect(ownChart.nodes.find((n) => n.employee.id === me.employeeId)?.employee.userId).toBe(
      me.userId,
    );
    expect(ownChart.nodes.find((n) => n.employee.id === m.employeeId)?.employee).toEqual(hidden);
    expect((await own.managerRows.list(me.employeeId))[0]?.manager).toEqual(hidden);
  });
});
