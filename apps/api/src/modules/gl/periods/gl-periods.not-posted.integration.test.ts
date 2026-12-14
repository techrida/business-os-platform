import { randomUUID } from 'node:crypto';

import { SUPPLY_GOODS_RECEIPT_CONFIRMED } from '@bos/contracts';
import { fiscalPeriods, fiscalYears, postingEvents } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { CloseCheckRegistry } from './close-check.registry';
import { GlPeriodsService } from './gl-periods.service';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { systemActor, withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness } from '../loaders/test/harness';

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
  const gates = h.moduleRef.get(PostingGateRegistry);
  gates.register({ owner: 'supply', postsFrom: () => Promise.resolve(null) });
});

afterAll(async () => {
  await h?.stop();
});

describe('period unposted event count', () => {
  it('L1 the period list counts unposted events through the poster', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { state: 'trial', generation: 1, booksStartDate: '2026-01-01' });
    await h.issueInvoice(w, {
      issueDate: '2026-08-10',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    await withTx(h.db, w.scope, systemActor('period-list-test'), async (tx) => {
      const [year] = await tx
        .insert(fiscalYears)
        .values({
          ...w.scope,
          label: '2083/84',
          startDate: '2026-04-14',
          endDate: '2027-04-13',
          createdBy: w.user.id,
        })
        .returning({ id: fiscalYears.id });
      if (!year) throw new Error('fiscal year was not created');
      const [period] = await tx
        .insert(fiscalPeriods)
        .values({
          ...w.scope,
          fiscalYearId: year.id,
          periodNo: 4,
          bsYear: 2083,
          bsMonth: 4,
          name: 'Shrawan 2083',
          startDate: '2026-07-17',
          endDate: '2026-08-16',
        })
        .returning({ id: fiscalPeriods.id });
      if (!period) throw new Error('fiscal period was not created');
      await tx.insert(postingEvents).values({
        ...w.scope,
        sourceType: 'receipt',
        sourceId: randomUUID(),
        event: SUPPLY_GOODS_RECEIPT_CONFIRMED,
        schemaVersion: 2,
        accountingDate: '2026-08-10',
        payload: {},
        createdBy: w.user.id,
      });
    });

    const caller = {
      current: () => ({
        scope: w.scope,
        actor: systemActor('period-list-test'),
        principal: { orgKind: 'staff', status: 'active' },
      }),
    };
    const periods = new GlPeriodsService(
      h.db,
      caller as never,
      new AuditService(h.db),
      {} as never,
      {} as never,
      new CloseCheckRegistry(),
      h.poster,
    );
    const years = await periods.listYears();
    expect(years[0]?.periods[0]?.notPosted).toBe(1);
  });
});
