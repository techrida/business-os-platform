// F24 integration coverage for depreciation runs, their posting, close check and route wiring.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { assetDepreciationRuns, assetDisposals, fiscalPeriods, postingEvents } from '@bos/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { CAN_KEY } from '../../../platform/authz/decorators';
import { AssetDepreciationController } from './asset-depreciation.controller';
import { AssetDepreciationModule } from './asset-depreciation.module';
import { AssetDepreciationService } from './asset-depreciation.service';
import { AssetDepreciationRunSubject } from './asset-depreciation-run.subject';
import {
  createAssetsHarness,
  createAssetsServiceStubs,
  hasPostingComponent,
  type AssetsHarness,
  type AssetsPeriodWorld,
} from '../test/harness';

let h: AssetsHarness;

beforeAll(async () => {
  h = await createAssetsHarness();
});
afterAll(async () => h?.stop());

const newWorld = (state: 'trial' | 'live' = 'trial') => h.newWorldWithPeriods(state);
const assetClass = (
  w: AssetsPeriodWorld,
  options?: Parameters<AssetsHarness['createAssetClass']>[1],
) => h.createAssetClass(w, options);
const asset = (
  w: AssetsPeriodWorld,
  classId: string,
  options?: Parameters<AssetsHarness['createFixedAsset']>[2],
) => h.createFixedAsset(w, classId, options);

function services(w: AssetsPeriodWorld) {
  const { caller, audit, submit, approvals } = createAssetsServiceStubs(w);
  return {
    submit,
    audit,
    runs: new AssetDepreciationService(h.db, caller, audit, approvals, h.ledger),
  };
}

async function setPending(w: Awaited<ReturnType<typeof newWorld>>, runId: string) {
  await withTx(h.db, w.scope, w.user, (tx) =>
    tx
      .update(assetDepreciationRuns)
      .set({ status: 'pending_approval' })
      .where(eq(assetDepreciationRuns.id, runId)),
  );
}

async function decide(
  w: Awaited<ReturnType<typeof newWorld>>,
  runId: string,
  outcome: 'approved' | 'returned' | 'rejected',
) {
  const svc = services(w);
  await withTx(h.db, w.scope, w.user, (tx) => svc.runs.decide(tx, runId, outcome));
  return svc;
}

describe('asset depreciation runs', () => {
  it('creates one line per eligible asset, skips non-depreciable and draft assets, and audits', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    const none = await assetClass(w, { method: 'none', usefulLifeMonths: null });
    const expected = await asset(w, cls.id);
    await asset(w, none.id);
    await asset(w, cls.id, { status: 'draft' });
    const svc = services(w);
    const run = await svc.runs.create(
      { fiscalPeriodId: w.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    expect(run).toMatchObject({
      status: 'draft',
      isTrial: true,
      lineCount: 1,
      totalNpr: '3333.33',
    });
    expect(run.lines).toMatchObject([
      { assetId: expected.id, openingNbv: '120000.00', amount: '3333.33', closingNbv: '116666.67' },
    ]);
    expect(svc.audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'asset.depreciation_run.created', entityId: run.id }),
    );
  });

  it('starts assets placed in service after the period in the next period and refuses duplicate or skipped periods', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    await asset(w, cls.id, { inServiceOn: '2026-07-20' });
    const svc = services(w);
    const run = await svc.runs.create(
      { fiscalPeriodId: w.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    expect(run.lines).toHaveLength(0);
    await expect(
      svc.runs.create({ fiscalPeriodId: w.periods[0]!.id, isTrial: false }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'DEPRECIATION_RUN_EXISTS' } });

    const w2 = await newWorld();
    const cls2 = await assetClass(w2);
    await asset(w2, cls2.id);
    await expect(
      services(w2).runs.create({ fiscalPeriodId: w2.periods[1]!.id, isTrial: false }, randomUUID()),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'DEPRECIATION_EARLIER_PERIOD_OPEN',
        details: { periodName: w2.periods[0]!.name },
      },
    });
  });

  it('refuses hard-closed and future periods', async () => {
    const w = await newWorld();
    const closedAt = new Date();
    await withTx(h.db, w.scope, w.user, (tx) =>
      tx
        .update(fiscalPeriods)
        .set({
          status: 'hard_closed',
          softClosedAt: closedAt,
          softClosedBy: w.user.id,
          hardClosedAt: closedAt,
          hardClosedBy: w.user.id,
        })
        .where(eq(fiscalPeriods.id, w.periods[0]!.id)),
    );
    const svc = services(w);
    await expect(
      svc.runs.create({ fiscalPeriodId: w.periods[0]!.id, isTrial: false }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'PERIOD_CLOSED' } });
    // Keep the last period strictly in the future regardless of the test run date (period 6 starts 2026-12-16).
    await withTx(h.db, w.scope, w.user, (tx) =>
      tx
        .update(fiscalPeriods)
        .set({ startDate: '2027-07-01', endDate: '2027-07-16' })
        .where(eq(fiscalPeriods.id, w.periods[5]!.id)),
    );
    await expect(
      svc.runs.create({ fiscalPeriodId: w.periods[5]!.id, isTrial: false }, randomUUID()),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('refuses example classes on live books but submits them on trial books', async () => {
    const live = await newWorld('live');
    const cls = await assetClass(live, { isExample: true });
    await asset(live, cls.id);
    const liveSvc = services(live);
    await expect(
      liveSvc.runs.create({ fiscalPeriodId: live.periods[0]!.id, isTrial: true }, randomUUID()),
    ).rejects.toMatchObject({ status: 400 });
    const liveRun = await liveSvc.runs.create(
      { fiscalPeriodId: live.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    await expect(
      liveSvc.runs.submit(liveRun.id, { expectedVersion: liveRun.version }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'DEPRECIATION_EXAMPLE_CONFIG' } });

    const trial = await newWorld('trial');
    const trialClass = await assetClass(trial, { isExample: true });
    await asset(trial, trialClass.id);
    const trialSvc = services(trial);
    const trialRun = await trialSvc.runs.create(
      { fiscalPeriodId: trial.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    const submitted = await trialSvc.runs.submit(
      trialRun.id,
      { expectedVersion: trialRun.version },
      randomUUID(),
    );
    expect(submitted).toMatchObject({ status: 'pending_approval', isTrial: true });
  });

  it('groups posted lines by class and cost centre, reverses only the latest run, and skips posting zero runs', async () => {
    const w = await newWorld();
    const classA = await assetClass(w, { name: 'A' });
    const classB = await assetClass(w, { name: 'B' });
    await asset(w, classA.id);
    await asset(w, classA.id);
    await asset(w, classB.id);
    const svc = services(w);
    const p1 = await svc.runs.create(
      { fiscalPeriodId: w.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    await setPending(w, p1.id);
    await decide(w, p1.id, 'approved');
    const p2 = await svc.runs.create(
      { fiscalPeriodId: w.periods[1]!.id, isTrial: false },
      randomUUID(),
    );
    await setPending(w, p2.id);
    await decide(w, p2.id, 'approved');
    await expect(
      svc.runs.reverse(p1.id, { expectedVersion: 2, reason: 'Correction' }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'DEPRECIATION_LATER_RUN_EXISTS' } });
    const reversed = await svc.runs.reverse(
      p2.id,
      { expectedVersion: 2, reason: 'Correction' },
      randomUUID(),
    );
    expect(reversed.status).toBe('reversed');
    const events = await withTx(
      h.db,
      w.scope,
      w.user,
      (tx) =>
        tx
          .select({ event: postingEvents.event, payload: postingEvents.payload })
          .from(postingEvents)
          .where(eq(postingEvents.sourceId, p1.id)),
      READ_ONLY,
    );
    expect(
      hasPostingComponent(
        events.find((event) => event.event === 'finance.depreciation.posted')?.payload,
        { key: 'depreciation' },
      ),
    ).toBe(true);
    const reversalEvents = await withTx(
      h.db,
      w.scope,
      w.user,
      (tx) =>
        tx
          .select({ event: postingEvents.event })
          .from(postingEvents)
          .where(eq(postingEvents.sourceId, p2.id)),
      READ_ONLY,
    );
    expect(
      reversalEvents.find((event) => event.event === 'finance.depreciation.reversed'),
    ).toBeDefined();

    const emptyWorld = await newWorld();
    const emptySvc = services(emptyWorld);
    const zero = await emptySvc.runs.create(
      { fiscalPeriodId: emptyWorld.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    await setPending(emptyWorld, zero.id);
    await decide(emptyWorld, zero.id, 'approved');
    expect((await emptySvc.runs.detail(zero.id)).totalNpr).toBe('0.00');
    const zeroEvents = await withTx(
      h.db,
      emptyWorld.scope,
      emptyWorld.user,
      (tx) =>
        tx
          .select({ id: postingEvents.id })
          .from(postingEvents)
          .where(eq(postingEvents.sourceId, zero.id)),
      READ_ONLY,
    );
    expect(zeroEvents).toHaveLength(0);
  });

  it('skips an asset with a pending disposal, allows returns, and replays submit idempotently', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    const a = await asset(w, cls.id);
    await withTx(h.db, w.scope, w.user, (tx) =>
      tx.insert(assetDisposals).values({
        ...w.scope,
        assetId: a.id,
        disposedOn: '2026-08-01',
        kind: 'scrap',
        requestedBy: w.user.id,
        status: 'pending_approval',
      }),
    );
    const svc = services(w);
    const run = await svc.runs.create(
      { fiscalPeriodId: w.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    expect(run.lines).toHaveLength(0);
    const returnedW = await newWorld();
    const cls2 = await assetClass(returnedW);
    await asset(returnedW, cls2.id);
    const returnedSvc = services(returnedW);
    const returnedRun = await returnedSvc.runs.create(
      { fiscalPeriodId: returnedW.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    await returnedSvc.runs.submit(returnedRun.id, { expectedVersion: 1 }, 'same-submit-key');
    await withTx(h.db, returnedW.scope, returnedW.user, (tx) =>
      returnedSvc.runs.decide(tx, returnedRun.id, 'returned'),
    );
    expect((await returnedSvc.runs.detail(returnedRun.id)).status).toBe('draft');
    await returnedSvc.runs.submit(returnedRun.id, { expectedVersion: 3 }, 'retry-submit-key');
    expect(returnedSvc.submit).toHaveBeenCalledTimes(2);

    const idempotentW = await newWorld();
    const idempotentClass = await assetClass(idempotentW);
    await asset(idempotentW, idempotentClass.id);
    const idempotentSvc = services(idempotentW);
    const idempotentRun = await idempotentSvc.runs.create(
      { fiscalPeriodId: idempotentW.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    const first = await idempotentSvc.runs.submit(
      idempotentRun.id,
      { expectedVersion: 1 },
      'same-key',
    );
    const second = await idempotentSvc.runs.submit(
      idempotentRun.id,
      { expectedVersion: 1 },
      'same-key',
    );
    expect(second).toStrictEqual(first);
    expect(idempotentSvc.submit).toHaveBeenCalledTimes(1);
  });

  it('close check reports missing runs, a posted run and no depreciable assets', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    await asset(w, cls.id);
    const svc = services(w);
    const blocked = await withTx(h.db, w.scope, w.user, (tx) =>
      svc.runs.closeCheck(tx, w.scope, w.periods[0]!),
    );
    expect(blocked).toMatchObject({ ok: false, blockers: 1 });
    const run = await svc.runs.create(
      { fiscalPeriodId: w.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    await setPending(w, run.id);
    await decide(w, run.id, 'approved');
    await expect(
      withTx(h.db, w.scope, w.user, (tx) => svc.runs.closeCheck(tx, w.scope, w.periods[0]!)),
    ).resolves.toMatchObject({ ok: true, detail: 'Depreciation posted' });
    const empty = await newWorld();
    await expect(
      withTx(h.db, empty.scope, empty.user, (tx) =>
        services(empty).runs.closeCheck(tx, empty.scope, empty.periods[0]!),
      ),
    ).resolves.toMatchObject({ ok: true, detail: 'No assets to depreciate' });
  });

  it('registers the approval subject and close check and places one permission marker on every route', () => {
    const registerSubject = vi.fn();
    const register = vi.fn();
    const module = new AssetDepreciationModule(
      { registerSubject } as never,
      { register } as never,
      {} as AssetDepreciationService,
    );
    module.onModuleInit();
    expect(registerSubject).toHaveBeenCalledWith(
      expect.objectContaining({ documentType: 'asset_depreciation_run' }),
    );
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ key: 'depreciation_posted' }));
    expect(new AssetDepreciationRunSubject({} as AssetDepreciationService).documentType).toBe(
      'asset_depreciation_run',
    );
    for (const [method, permission] of [
      ['list', 'asset.read'],
      ['detail', 'asset.read'],
      ['create', 'asset.depreciate'],
      ['submit', 'asset.depreciate'],
      ['reverse', 'asset.depreciate'],
    ] as const) {
      expect(Reflect.getMetadata(CAN_KEY, AssetDepreciationController.prototype[method])).toBe(
        permission,
      );
    }
  });

  it('returns no runs to another entity', async () => {
    const w = await newWorld();
    const cls = await assetClass(w);
    await asset(w, cls.id);
    await services(w).runs.create(
      { fiscalPeriodId: w.periods[0]!.id, isTrial: false },
      randomUUID(),
    );
    const other = await newWorld();
    await expect(services(other).runs.list({ limit: 25, offset: 0 })).resolves.toMatchObject({
      items: [],
      total: 0,
    });
  });
});
