// F24 integration coverage for disposal requests, posting and schedule reads.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  assetAssignments,
  assetClasses,
  assetDepreciationLines,
  assetDepreciationRuns,
  assetDisposals,
  fixedAssets,
  fiscalPeriods,
  fiscalYears,
  postingEvents,
} from '@bos/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import type { Principal } from '../../../platform/authz/principal';
import type { AuditService } from '../../../platform/audit/audit.service';
import type { ApprovalsService } from '../../approvals/requests.service';
import { AssetDisposalsService } from './asset-disposals.service';
import { createAssetsHarness, type AssetsHarness } from '../test/harness';

let h: AssetsHarness;
let seq = 1000;

beforeAll(async () => {
  h = await createAssetsHarness();
});
afterAll(async () => h?.stop());

async function newWorld() {
  const w = await h.newWorld();
  await h.seedBooks(w, { state: 'trial' });
  const scope = w.scope;
  const year = await withTx(h.db, scope, w.user, (tx) =>
    tx
      .insert(fiscalYears)
      .values({
        ...scope,
        label: `2083/${String(++seq).slice(-2)}`,
        startDate: '2026-07-17',
        endDate: '2027-07-16',
        createdBy: w.user.id,
      })
      .returning({ id: fiscalYears.id }),
  );
  const fiscalYearId = year[0]!.id;
  const data = [
    {
      periodNo: 1,
      bsMonth: 4,
      name: 'Shrawan 2083',
      startDate: '2026-07-17',
      endDate: '2026-08-16',
    },
    {
      periodNo: 2,
      bsMonth: 5,
      name: 'Bhadau 2083',
      startDate: '2026-08-17',
      endDate: '2026-09-16',
    },
    {
      periodNo: 3,
      bsMonth: 6,
      name: 'Ashwin 2083',
      startDate: '2026-09-17',
      endDate: '2026-10-17',
    },
    {
      periodNo: 4,
      bsMonth: 7,
      name: 'Kartik 2083',
      startDate: '2026-10-18',
      endDate: '2026-11-16',
    },
    {
      periodNo: 5,
      bsMonth: 8,
      name: 'Mangsir 2083',
      startDate: '2026-11-17',
      endDate: '2026-12-15',
    },
    { periodNo: 6, bsMonth: 9, name: 'Poush 2083', startDate: '2026-12-16', endDate: '2027-01-14' },
  ];
  const periods = await withTx(h.db, scope, w.user, (tx) =>
    tx
      .insert(fiscalPeriods)
      .values(data.map((item) => ({ ...scope, fiscalYearId, bsYear: 2083, ...item })))
      .returning(),
  );
  return { ...w, periods };
}

async function assetClass(w: Awaited<ReturnType<typeof newWorld>>) {
  const rows = await withTx(h.db, w.scope, w.user, (tx) =>
    tx
      .insert(assetClasses)
      .values({
        ...w.scope,
        name: `Class ${randomUUID()}`,
        method: 'straight_line',
        usefulLifeMonths: 36,
        residualPct: '0',
        isExample: false,
      })
      .returning(),
  );
  return rows[0]!;
}

async function asset(
  w: Awaited<ReturnType<typeof newWorld>>,
  classId: string,
  options: { cost?: string; openingAccumulated?: string; status?: 'active' | 'draft' } = {},
) {
  const n = ++seq;
  const rows = await withTx(h.db, w.scope, w.user, (tx) =>
    tx
      .insert(fixedAssets)
      .values({
        ...w.scope,
        number: `FA-2083/84-${String(n).padStart(6, '0')}`,
        seq: n,
        fiscalYear: '2083/84',
        name: `Laptop ${n}`,
        assetClassId: classId,
        acquiredOn: '2026-07-17',
        inServiceOn: '2026-07-17',
        cost: options.cost ?? '120000.00',
        openingAccumulated: options.openingAccumulated ?? '9999.99',
        status: options.status ?? 'active',
      })
      .returning(),
  );
  return rows[0]!;
}

function services(w: Awaited<ReturnType<typeof newWorld>>) {
  const caller = { current: () => ({ scope: w.scope, actor: w.user, principal: {} as Principal }) };
  const audit = { record: vi.fn(() => Promise.resolve()) } as unknown as AuditService;
  const submit = vi.fn(() => Promise.resolve({ status: 'pending' as const, requestId: null }));
  const approvals = { submit } as unknown as ApprovalsService;
  return {
    submit,
    audit,
    disposals: new AssetDisposalsService(h.db, caller, audit, approvals, h.ledger),
  };
}

function hasPostingComponent(
  payload: unknown,
  expected: { key: string; amount?: string },
): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const rawComponents: unknown = Reflect.get(payload, 'components');
  const components: unknown[] = Array.isArray(rawComponents) ? rawComponents : [];
  return components.some((component) => {
    if (typeof component !== 'object' || component === null) return false;
    const key: unknown = Reflect.get(component, 'key');
    const amount: unknown = Reflect.get(component, 'amount');
    return key === expected.key && (expected.amount === undefined || amount === expected.amount);
  });
}

async function request(
  w: Awaited<ReturnType<typeof newWorld>>,
  assetId: string,
  options: { kind?: 'sale' | 'scrap' | 'loss'; proceeds?: string } = {},
) {
  const svc = services(w);
  const body = {
    expectedVersion: 1,
    disposedOn: w.periods[2]!.endDate,
    kind: options.kind ?? 'scrap',
    proceeds: options.proceeds ?? '0.00',
    ...(options.kind === 'sale' ? { proceedsBankAccountId: w.bankAccountId } : {}),
  } as const;
  const disposal = await svc.disposals.dispose(assetId, body, randomUUID());
  return { svc, disposal };
}

async function decide(
  w: Awaited<ReturnType<typeof newWorld>>,
  disposalId: string,
  outcome: 'approved' | 'returned' | 'rejected',
) {
  const svc = services(w);
  await withTx(h.db, w.scope, w.user, (tx) => svc.disposals.decide(tx, disposalId, outcome));
  return svc;
}

describe('asset disposals', () => {
  it('requests approval with the required facts and prevents a second pending disposal', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    const a = await asset(w, cls.id);
    const svc = services(w);
    const disposal = await svc.disposals.dispose(
      a.id,
      { expectedVersion: 1, disposedOn: '2026-10-17', kind: 'scrap', proceeds: '0.00' },
      randomUUID(),
    );
    expect(disposal).toMatchObject({ status: 'pending_approval', assetId: a.id, kind: 'scrap' });
    expect(svc.submit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        documentType: 'asset_disposal',
        facts: { amountNpr: '120000.00', kind: 'scrap' },
      }),
    );
    await expect(
      svc.disposals.dispose(
        a.id,
        { expectedVersion: 1, disposedOn: '2026-10-17', kind: 'scrap', proceeds: '0.00' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_DISPOSAL_PENDING' } });
  });

  it('posts cost, accumulated depreciation, proceeds and gain for a sale and closes assignments', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    const a = await asset(w, cls.id);
    await withTx(h.db, w.scope, w.user, (tx) =>
      tx.insert(assetAssignments).values({
        ...w.scope,
        assetId: a.id,
        holderKind: 'location',
        holderLabel: 'Finance floor',
        fromDate: '2026-07-17',
        createdBy: w.user.id,
      }),
    );
    const { disposal } = await request(w, a.id, { kind: 'sale', proceeds: '115000.00' });
    await decide(w, disposal.id, 'approved');
    const event = await withTx(
      h.db,
      w.scope,
      w.user,
      (tx) =>
        tx
          .select({
            event: postingEvents.event,
            accountingDate: postingEvents.accountingDate,
            payload: postingEvents.payload,
          })
          .from(postingEvents)
          .where(eq(postingEvents.sourceId, disposal.id)),
      READ_ONLY,
    );
    const posted = event.find((row) => row.event === 'finance.asset.disposed');
    expect(posted?.accountingDate).toBe('2026-10-17');
    expect(hasPostingComponent(posted?.payload, { key: 'cost', amount: '120000.00' })).toBe(true);
    expect(hasPostingComponent(posted?.payload, { key: 'accumulated', amount: '9999.99' })).toBe(
      true,
    );
    expect(hasPostingComponent(posted?.payload, { key: 'proceeds', amount: '115000.00' })).toBe(
      true,
    );
    expect(hasPostingComponent(posted?.payload, { key: 'gain', amount: '4999.99' })).toBe(true);
    const stored = await withTx(
      h.db,
      w.scope,
      w.user,
      (tx) => tx.select().from(assetDisposals).where(eq(assetDisposals.id, disposal.id)),
      READ_ONLY,
    );
    expect(stored[0]).toMatchObject({
      status: 'posted',
      nbvNpr: '110000.01',
      gainLossNpr: '4999.99',
    });
    const fixed = await withTx(
      h.db,
      w.scope,
      w.user,
      (tx) => tx.select().from(fixedAssets).where(eq(fixedAssets.id, a.id)),
      READ_ONLY,
    );
    expect(fixed[0]).toMatchObject({ status: 'disposed', disposedOn: '2026-10-17' });
    const assignments = await withTx(
      h.db,
      w.scope,
      w.user,
      (tx) => tx.select().from(assetAssignments).where(eq(assetAssignments.assetId, a.id)),
      READ_ONLY,
    );
    expect(assignments[0]?.toDate).toBe('2026-10-17');
  });

  it('posts the loss on an under-value sale and scraps the full net value', async () => {
    const lossWorld = await newWorld();
    const lossClass = await assetClass(lossWorld);
    const lossAsset = await asset(lossWorld, lossClass.id);
    const lossRequest = await request(lossWorld, lossAsset.id, {
      kind: 'sale',
      proceeds: '100000.00',
    });
    await decide(lossWorld, lossRequest.disposal.id, 'approved');
    const lossEvent = await withTx(
      h.db,
      lossWorld.scope,
      lossWorld.user,
      (tx) =>
        tx
          .select({ payload: postingEvents.payload })
          .from(postingEvents)
          .where(eq(postingEvents.sourceId, lossRequest.disposal.id)),
      READ_ONLY,
    );
    expect(hasPostingComponent(lossEvent[0]?.payload, { key: 'loss', amount: '10000.01' })).toBe(
      true,
    );

    const scrapWorld = await newWorld();
    const scrapClass = await assetClass(scrapWorld);
    const scrapAsset = await asset(scrapWorld, scrapClass.id);
    const scrapRequest = await request(scrapWorld, scrapAsset.id);
    await decide(scrapWorld, scrapRequest.disposal.id, 'approved');
    const scrapEvent = await withTx(
      h.db,
      scrapWorld.scope,
      scrapWorld.user,
      (tx) =>
        tx
          .select({ payload: postingEvents.payload })
          .from(postingEvents)
          .where(eq(postingEvents.sourceId, scrapRequest.disposal.id)),
      READ_ONLY,
    );
    expect(hasPostingComponent(scrapEvent[0]?.payload, { key: 'loss', amount: '110000.01' })).toBe(
      true,
    );
    expect(hasPostingComponent(scrapEvent[0]?.payload, { key: 'proceeds' })).toBe(false);
  });

  it('rejects inactive assets, missing sale account, non-sale proceeds, earlier disposal dates and pending runs', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    const draft = await asset(w, cls.id, { status: 'draft' });
    const svc = services(w);
    await expect(
      svc.disposals.dispose(
        draft.id,
        { expectedVersion: 1, disposedOn: '2026-10-17', kind: 'scrap', proceeds: '0.00' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_NOT_ACTIVE' } });
    const a = await asset(w, cls.id);
    await expect(
      svc.disposals.dispose(
        a.id,
        { expectedVersion: 1, disposedOn: '2026-10-17', kind: 'sale', proceeds: '10.00' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      svc.disposals.dispose(
        a.id,
        { expectedVersion: 1, disposedOn: '2026-10-17', kind: 'scrap', proceeds: '10.00' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 400 });
    await withTx(h.db, w.scope, w.user, async (tx) => {
      const [run] = await tx
        .insert(assetDepreciationRuns)
        .values({
          ...w.scope,
          fiscalPeriodId: w.periods[0]!.id,
          status: 'posted',
          isTrial: true,
          preparedBy: w.user.id,
          postedAt: new Date(),
          totalNpr: '3333.33',
        })
        .returning();
      await tx.insert(assetDepreciationLines).values({
        ...w.scope,
        runId: run!.id,
        assetId: a.id,
        assetClassId: cls.id,
        openingNbv: '120000.00',
        amount: '3333.33',
        closingNbv: '116666.67',
      });
    });
    await expect(
      svc.disposals.dispose(
        a.id,
        { expectedVersion: 1, disposedOn: '2026-08-16', kind: 'scrap', proceeds: '0.00' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 400 });
    const pendingAsset = await asset(w, cls.id);
    await withTx(h.db, w.scope, w.user, async (tx) => {
      const [run] = await tx
        .insert(assetDepreciationRuns)
        .values({
          ...w.scope,
          fiscalPeriodId: w.periods[1]!.id,
          status: 'pending_approval',
          isTrial: true,
          preparedBy: w.user.id,
          totalNpr: '3333.33',
        })
        .returning();
      await tx.insert(assetDepreciationLines).values({
        ...w.scope,
        runId: run!.id,
        assetId: pendingAsset.id,
        assetClassId: cls.id,
        openingNbv: '120000.00',
        amount: '3333.33',
        closingNbv: '116666.67',
      });
    });
    await expect(
      svc.disposals.dispose(
        pendingAsset.id,
        { expectedVersion: 1, disposedOn: '2026-10-17', kind: 'scrap', proceeds: '0.00' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'invalid_transition' } });
  });

  it('frees the asset after rejection and returns the newest disposal or null', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    const a = await asset(w, cls.id);
    const svc = services(w);
    await expect(svc.disposals.latest(a.id)).resolves.toBeNull();
    const first = await request(w, a.id);
    await decide(w, first.disposal.id, 'rejected');
    expect((await services(w).disposals.latest(a.id))?.status).toBe('rejected');
    const second = await request(w, a.id);
    expect((await services(w).disposals.latest(a.id))?.id).toBe(second.disposal.id);
    await expect(svc.disposals.latest(randomUUID())).rejects.toMatchObject({ status: 404 });
    const assetAfter = await withTx(
      h.db,
      w.scope,
      w.user,
      (tx) => tx.select().from(fixedAssets).where(eq(fixedAssets.id, a.id)),
      READ_ONLY,
    );
    expect(assetAfter[0]?.status).toBe('active');
  });

  it('lists posted and reversed months and projects from the remaining book value', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    const a = await asset(w, cls.id, { openingAccumulated: '0.00' });
    await withTx(h.db, w.scope, w.user, async (tx) => {
      const amounts = [
        {
          period: w.periods[0]!,
          opening: '120000.00',
          closing: '116666.67',
          status: 'posted' as const,
        },
        {
          period: w.periods[1]!,
          opening: '116666.67',
          closing: '113333.34',
          status: 'posted' as const,
        },
        {
          period: w.periods[2]!,
          opening: '113333.34',
          closing: '110000.01',
          status: 'reversed' as const,
        },
      ];
      for (const item of amounts) {
        const [run] = await tx
          .insert(assetDepreciationRuns)
          .values({
            ...w.scope,
            fiscalPeriodId: item.period.id,
            status: item.status,
            isTrial: true,
            preparedBy: w.user.id,
            postedAt: new Date(),
            totalNpr: '3333.33',
          })
          .returning();
        await tx.insert(assetDepreciationLines).values({
          ...w.scope,
          runId: run!.id,
          assetId: a.id,
          assetClassId: cls.id,
          openingNbv: item.opening,
          amount: '3333.33',
          closingNbv: item.closing,
        });
      }
    });
    const svc = services(w).disposals;
    const schedule = await svc.schedule(a.id);
    expect(schedule).toMatchObject({ residualNpr: '0.00' });
    expect(schedule.posted.map(({ status }) => status)).toEqual(['posted', 'posted', 'reversed']);
    expect(schedule.projected[0]).toMatchObject({
      monthNo: 1,
      amountNpr: '3333.33',
      closingNbvNpr: '110000.01',
    });
    await withTx(h.db, w.scope, w.user, (tx) =>
      tx
        .update(fixedAssets)
        .set({ status: 'disposed', disposedOn: '2026-10-17' })
        .where(eq(fixedAssets.id, a.id)),
    );
    const disposedSchedule = await svc.schedule(a.id);
    expect(disposedSchedule.projected).toEqual([]);
  });
});
