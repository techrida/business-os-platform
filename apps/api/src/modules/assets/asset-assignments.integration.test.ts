import { departments, employees } from '@bos/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withTx } from '../../platform/db/tx';
import { AssetClassesService } from './asset-classes.service';
import { AssetError, AssetsService } from './assets.service';
import { createAssetsHarness } from './test/harness';
import type { AssetsHarness } from './test/harness';
let h: AssetsHarness;
beforeAll(async () => {
  h = await createAssetsHarness();
});
afterAll(async () => h?.stop());
describe('asset holder history', () => {
  it('closes the old place when a new place starts', async () => {
    const w = await h.newWorld();
    const caller = { current: () => ({ scope: w.scope, actor: w.user, principal: {} }) };
    const audit = { record: vi.fn() };
    const classes = new AssetClassesService(h.db, caller as never, audit as never);
    const c = await classes.create(
      { name: 'Assignment fixtures', method: 'none', residualPct: '0' },
      'c',
    );
    const assets = new AssetsService(
      h.db,
      caller as never,
      audit as never,
      {
        issue: () => Promise.resolve({ number: 'FA-2083-101', seq: 101, fiscalYear: '2083/84' }),
      } as never,
    );
    const asset = await assets.create(
      { name: 'Assigned asset', assetClassId: c.id, acquiredOn: '2026-04-14', cost: '1.00' },
      'a',
    );
    const one = await assets.assign(
      asset.id,
      {
        expectedVersion: asset.version,
        holderKind: 'location',
        holderLabel: 'Main office',
        fromDate: '2026-04-15',
      },
      'g1',
    );
    const two = await assets.assign(
      asset.id,
      {
        expectedVersion: one.version,
        holderKind: 'location',
        holderLabel: 'Branch office',
        fromDate: '2026-04-20',
      },
      'g2',
    );
    expect(two.assignments).toHaveLength(2);
    expect(two.assignments.find((x) => x.toDate === null)?.holderLabel).toBe('Branch office');
    expect(two.assignments.find((x) => x.toDate !== null)?.toDate).toBe('2026-04-20');
  });

  it('BUG-A2 rejects non-live employees and retired departments with 422 ASSET_HOLDER_INVALID', async () => {
    const w = await h.newWorld();
    const caller = { current: () => ({ scope: w.scope, actor: w.user, principal: {} }) };
    const audit = { record: vi.fn() };
    const classes = new AssetClassesService(h.db, caller as never, audit as never);
    const c = await classes.create(
      { name: 'Holder validation fixtures', method: 'none', residualPct: '0' },
      'c-holder',
    );
    const assets = new AssetsService(
      h.db,
      caller as never,
      audit as never,
      {
        issue: () => Promise.resolve({ number: 'FA-2083-102', seq: 102, fiscalYear: '2083/84' }),
      } as never,
    );
    const asset = await assets.create(
      { name: 'Laptop', assetClassId: c.id, acquiredOn: '2026-04-14', cost: '100.00' },
      'a-holder',
    );

    const seeded = await withTx(h.db, w.scope, w.user, async (tx) => {
      const [activeEmp] = await tx
        .insert(employees)
        .values({
          ...w.scope,
          employeeNo: 'EMP-ACT-1',
          legalName: 'Active Staff',
          status: 'active',
        })
        .returning({ id: employees.id });
      const [exitedEmp] = await tx
        .insert(employees)
        .values({
          ...w.scope,
          employeeNo: 'EMP-EXT-1',
          legalName: 'Exited Staff',
          status: 'exited',
          exitDate: '2026-04-01',
          exitReason: 'Resigned',
        })
        .returning({ id: employees.id });
      const [activeDept] = await tx
        .insert(departments)
        .values({ ...w.scope, name: 'Engineering', status: 'active' })
        .returning({ id: departments.id });
      const [retiredDept] = await tx
        .insert(departments)
        .values({
          ...w.scope,
          name: 'Legacy Ops',
          status: 'retired',
          retiredAt: new Date(),
        })
        .returning({ id: departments.id });
      return {
        activeEmpId: activeEmp!.id,
        exitedEmpId: exitedEmp!.id,
        activeDeptId: activeDept!.id,
        retiredDeptId: retiredDept!.id,
      };
    });

    await expect(
      assets.assign(
        asset.id,
        {
          expectedVersion: asset.version,
          holderKind: 'employee',
          holderId: seeded.exitedEmpId,
          fromDate: '2026-04-15',
        },
        'g-exited',
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AssetError &&
        err.getStatus() === 422 &&
        (err.getResponse() as { code?: string }).code === 'ASSET_HOLDER_INVALID',
    );

    await expect(
      assets.assign(
        asset.id,
        {
          expectedVersion: asset.version,
          holderKind: 'department',
          holderId: seeded.retiredDeptId,
          fromDate: '2026-04-15',
        },
        'g-retired',
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AssetError &&
        err.getStatus() === 422 &&
        (err.getResponse() as { code?: string }).code === 'ASSET_HOLDER_INVALID',
    );

    const assignedEmp = await assets.assign(
      asset.id,
      {
        expectedVersion: asset.version,
        holderKind: 'employee',
        holderId: seeded.activeEmpId,
        fromDate: '2026-04-15',
      },
      'g-active-emp',
    );
    expect(assignedEmp.assignments[0]?.holderId).toBe(seeded.activeEmpId);

    const assignedDept = await assets.assign(
      asset.id,
      {
        expectedVersion: assignedEmp.version,
        holderKind: 'department',
        holderId: seeded.activeDeptId,
        fromDate: '2026-04-16',
      },
      'g-active-dept',
    );
    expect(assignedDept.assignments.find((x) => x.toDate === null)?.holderId).toBe(
      seeded.activeDeptId,
    );
  });
});
