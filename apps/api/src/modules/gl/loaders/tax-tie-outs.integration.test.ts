// Integration tests of the VAT and TDS tie-outs after the tax-period move and tax payments (P7 unit F21, G1 to G3).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/loaders/tax-tie-outs.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { bsOf, createTaxReturnsHelpers, TAX_BS as BS } from '../../tax/returns/test/harness';
import { createLoaderHarness, type LoaderHarness, type World } from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const M_BS = bsOf('2026-11-25');
const PREV_BS = bsOf('2026-10-25');

let h: LoaderHarness;

const tax = createTaxReturnsHelpers(() => h, 'tax-tie-out-test');

interface Ctx {
  w: World;
  periodId: string;
  periodName: string;
  periodStart: string;
  periodEnd: string;
  userId: string;
  approverId: string;
}

async function setup(): Promise<Ctx> {
  const tw = await tax.openWorld();
  const period = tw.periods.find((r) => r.periodNo === M_BS.periodNo)!;
  return {
    w: tw.w,
    periodId: period.id,
    periodName: period.name,
    periodStart: period.startDate,
    periodEnd: period.endDate,
    userId: tw.finance1,
    approverId: tw.finance2,
  };
}

const returnsAs = (c: Ctx) => tax.returnsAs(c.w, c.userId);
const payoutsAs = (c: Ctx, userId: string) => tax.payoutsAs(c.w, userId);
const paymentsAs = (c: Ctx, userId: string) => tax.paymentsAs(c.w, userId);
const setTaxPeriod = (c: Ctx, table: 'invoices' | 'vendor_bills', id: string, day: string) =>
  tax.setTaxPeriod(c.w, table, id, day);
const cleanDoc = (c: Ctx, ownerType: string, ownerId: string) =>
  tax.proofDoc(c.w, ownerType, ownerId);
const setFiling = (c: Ctx) => tax.setFiling(c.w, true);

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

describe('VAT tie-outs read the tax period and ignore filings', () => {
  it('G1 T6 and T7 read the tax period', async () => {
    const c = await setup();
    const prev = BS.find((p) => p.name === PREV_BS.name)!;
    const inv = await h.issueInvoice(c.w, {
      issueDate: prev.start,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    await setTaxPeriod(c, 'invoices', inv.invoiceId, c.periodStart);
    const bill = await h.approveBill(c.w, {
      invoiceDate: prev.start,
      lines: [{ net: '1000.00', vat: '130.00', creditable: true }],
    });
    await setTaxPeriod(c, 'vendor_bills', bill.billId, c.periodStart);
    // F05 moves the posting event's accounting date with the tax period; mirror that on the journal date.
    const client = await h.ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
                set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:tax-tieout', true),
                set_config('bos.correlation_id', 'tax-tieout-0001', true)`,
        [c.w.scope.tenantId, c.w.scope.organizationId],
      );
      await client.query(
        `ALTER TABLE app.posting_events DISABLE TRIGGER "posting_events_append_only"`,
      );
      await client.query(
        `UPDATE app.posting_events SET accounting_date = $1::date
          WHERE tenant_id = $2::uuid AND organization_id = $3::uuid
            AND ((source_type = 'tax_invoice' AND source_id = $4::uuid)
              OR (source_type = 'vendor_bill' AND source_id = $5::uuid))`,
        [c.periodStart, c.w.scope.tenantId, c.w.scope.organizationId, inv.invoiceId, bill.billId],
      );
      await client.query('COMMIT');
      await client.query(
        `ALTER TABLE app.posting_events ENABLE TRIGGER "posting_events_append_only"`,
      );
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      await client
        .query(`ALTER TABLE app.posting_events ENABLE TRIGGER "posting_events_append_only"`)
        .catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    await h.postAll(c.w);
    const before = await h.tieOuts(c.w, prev.end);
    const t6Before = before.find((t) => t.key === 'T6');
    const t7Before = before.find((t) => t.key === 'T7');
    expect(t6Before?.difference).toBe('0.00');
    expect(t7Before?.difference).toBe('0.00');
    expect(t6Before?.right).toBe('0.00');
    expect(t7Before?.right).toBe('0.00');
    const moved = await h.tieOuts(c.w, c.periodEnd);
    expect(moved.find((t) => t.key === 'T6')?.difference).toBe('0.00');
    expect(moved.find((t) => t.key === 'T7')?.difference).toBe('0.00');
    expect(moved.find((t) => t.key === 'T6')?.right).toBe('130.00');
    expect(moved.find((t) => t.key === 'T7')?.right).toBe('130.00');
  });

  it('G2 a filed return does not break the VAT tie-outs', async () => {
    const c = await setup();
    await h.issueInvoice(c.w, {
      issueDate: c.periodStart,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    await h.approveBill(c.w, {
      invoiceDate: c.periodStart,
      lines: [{ net: '1000.00', vat: '130.00', creditable: true }],
    });
    await h.postAll(c.w);
    const returns = returnsAs(c);
    const opened = await returns.open({ kind: 'vat', fiscalPeriodId: c.periodId }, randomUUID());
    const prepared = await returns.prepare(
      opened.id,
      { expectedVersion: opened.version },
      randomUUID(),
    );
    await setFiling(c);
    const proof = await cleanDoc(c, 'tax_return', opened.id);
    await returns.file(
      opened.id,
      {
        expectedVersion: prepared.version,
        filedOn: '2026-12-20',
        filingReference: 'IRD-001',
        proofDocumentId: proof,
      },
      randomUUID(),
    );
    await h.postAll(c.w);
    const ties = await h.tieOuts(c.w, c.periodEnd);
    expect(ties.find((t) => t.key === 'T6')?.difference).toBe('0.00');
    expect(ties.find((t) => t.key === 'T7')?.difference).toBe('0.00');
  });

  it('G3 T8 subtracts confirmed TDS payments by their posting day', async () => {
    const c = await setup();
    await h.approveBill(c.w, {
      invoiceDate: c.periodStart,
      lines: [{ net: '10000.00', vat: '0.00', tds: '150.00', creditable: true }],
    });
    await h.postAll(c.w);
    const proof = await cleanDoc(c, 'tax_payment', c.w.scope.organizationId);
    const recorded = await paymentsAs(c, c.userId).record(
      {
        lines: [{ kind: 'tds', fiscalPeriodId: c.periodId, amount: '150.00' }],
        method: 'bank_transfer',
        fromBankAccountId: c.w.bankAccountId,
        paidOn: c.periodEnd,
        proofDocumentIds: [proof],
      },
      randomUUID(),
    );
    await payoutsAs(c, c.approverId).confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    await h.postAll(c.w);
    const dayBefore = new Date(`${c.periodEnd}T00:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const before = dayBefore.toISOString().slice(0, 10);
    expect((await h.tieOuts(c.w, before)).find((t) => t.key === 'T8')?.difference).toBe('0.00');
    expect((await h.tieOuts(c.w, c.periodEnd)).find((t) => t.key === 'T8')?.difference).toBe(
      '0.00',
    );
    await payoutsAs(c, c.approverId).reverseCommand(
      recorded.id,
      { expectedVersion: 2, reason: 'Bounced' },
      randomUUID(),
    );
    await h.postAll(c.w);
    expect((await h.tieOuts(c.w, '2026-12-25')).find((t) => t.key === 'T8')?.difference).toBe(
      '0.00',
    );
    expect((await h.tieOuts(c.w, before)).find((t) => t.key === 'T8')?.difference).toBe('0.00');
  });
});
