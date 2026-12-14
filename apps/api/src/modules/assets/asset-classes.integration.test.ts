import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AssetClassesService } from './asset-classes.service';
import { createAssetsHarness } from './test/harness';
import type { AssetsHarness } from './test/harness';
import type { Principal } from '../../platform/authz/principal';
import type { AuditService } from '../../platform/audit/audit.service';
let h: AssetsHarness;
beforeAll(async () => {
  h = await createAssetsHarness();
});
afterAll(async () => h?.stop());
describe('asset classes', () => {
  it('creates an example class and lists it', async () => {
    const w = await h.newWorld();
    const service = new AssetClassesService(
      h.db,
      { current: () => ({ scope: w.scope, actor: w.user, principal: {} as Principal }) },
      { record: vi.fn(() => Promise.resolve()) } as unknown as AuditService,
    );
    const row = await service.create(
      { name: 'Computers', method: 'straight_line', usefulLifeMonths: 60, residualPct: '0' },
      'class-create-1',
    );
    expect(row).toMatchObject({
      name: 'Computers',
      isExample: true,
      status: 'active',
      linked: false,
      assetCount: 0,
    });
    await expect(service.list()).resolves.toEqual([row]);
  });
  it('rejects a duplicate name and retires a class once', async () => {
    const w = await h.newWorld();
    const service = new AssetClassesService(
      h.db,
      { current: () => ({ scope: w.scope, actor: w.user, principal: {} as Principal }) },
      { record: vi.fn(() => Promise.resolve()) } as unknown as AuditService,
    );
    const row = await service.create(
      { name: 'Vehicles', method: 'diminishing_balance', rateBp: 1250, residualPct: '5' },
      'class-create-2',
    );
    await expect(
      service.create({ name: 'vehicles', method: 'none', residualPct: '0' }, 'class-create-3'),
    ).rejects.toMatchObject({ status: 409 });
    const retired = await service.retire(
      row.id,
      { expectedVersion: row.version },
      'class-retire-1',
    );
    expect(retired.status).toBe('retired');
  });
});
