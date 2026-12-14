import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AssetClassesService } from './asset-classes.service';
import { AssetsService } from './assets.service';
import { createAssetsHarness } from './test/harness';
import type { AssetsHarness } from './test/harness';
import type { Principal } from '../../platform/authz/principal';
import type { AuditService } from '../../platform/audit/audit.service';
let h: AssetsHarness;
beforeAll(async () => {
  h = await createAssetsHarness();
});
afterAll(async () => h?.stop());
function services(w: Awaited<ReturnType<AssetsHarness['newWorld']>>) {
  const caller = { current: () => ({ scope: w.scope, actor: w.user, principal: {} as Principal }) };
  const recordAudit = vi.fn(() => Promise.resolve());
  const audit = { record: recordAudit } as unknown as AuditService;
  const classes = new AssetClassesService(h.db, caller, audit);
  const seq = { n: 0 };
  const numbering = {
    issue: vi.fn(() => {
      seq.n++;
      return Promise.resolve({
        number: `FA-2083-${String(seq.n).padStart(3, '0')}`,
        seq: seq.n,
        fiscalYear: '2083/84',
      });
    }),
  };
  return {
    classes,
    assets: new AssetsService(h.db, caller, audit, numbering as never),
    recordAudit,
  };
}
describe('fixed asset register', () => {
  it('creates and reads a hand-added asset with its class and values', async () => {
    const w = await h.newWorld();
    const s = services(w);
    const c = await s.classes.create(
      { name: 'Laptops', method: 'straight_line', usefulLifeMonths: 48, residualPct: '0' },
      'c1',
    );
    const created = await s.assets.create(
      { name: 'Finance laptop', assetClassId: c.id, acquiredOn: '2026-04-14', cost: '120000.00' },
      'a1',
    );
    expect(created).toMatchObject({
      number: 'FA-2083-001',
      name: 'Finance laptop',
      status: 'draft',
      netBookValueNpr: '120000.00',
      assetClassIsExample: true,
    });
    await expect(s.assets.get(created.id)).resolves.toMatchObject({
      id: created.id,
      assignments: [],
      source: { vendorBillId: null },
    });
  });
  it('keeps the approved bill reference and rejects a reused bill line', async () => {
    const w = await h.newWorld();
    const s = services(w);
    const c = await s.classes.create(
      { name: 'Bill assets', method: 'none', residualPct: '0' },
      'c2',
    );
    const line = await h.billLine(w, '2.0000');
    const body = {
      name: 'Bill asset',
      assetClassId: c.id,
      acquiredOn: '2026-04-14',
      cost: '100.00',
      vendorBillLineId: line.id,
    };
    const created = await s.assets.create(body, 'a2');
    expect(created.source).toMatchObject({
      vendorBillId: line.billId,
      vendorBillNumber: line.billNumber,
    });
    await s.assets.create({ ...body, name: 'Second bill asset' }, 'a3');
    await expect(
      s.assets.create({ ...body, name: 'Third bill asset' }, 'a4'),
    ).rejects.toMatchObject({ status: 409 });
  });
  it('audits export in the same write transaction as its register read', async () => {
    const w = await h.newWorld();
    const s = services(w);
    const c = await s.classes.create(
      { name: 'Export assets', method: 'none', residualPct: '0' },
      'export-class',
    );
    await s.assets.create(
      { name: 'Export fixture', assetClassId: c.id, acquiredOn: '2026-04-14', cost: '10.00' },
      'export-asset',
    );

    await expect(s.assets.export({ limit: 25, offset: 0 })).resolves.toHaveLength(1);
    expect(s.recordAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'asset.register.exported',
        entityId: w.scope.organizationId,
      }),
    );
  });
});
