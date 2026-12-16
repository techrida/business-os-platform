import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AssetClassesService } from './asset-classes.service';
import { AssetsService } from './assets.service';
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
});
