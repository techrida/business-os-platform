import { randomUUID } from 'node:crypto';

import { postingEvents, scoped, vendorBillLines } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { GlStockValuationService } from '../stock-valuation/gl-stock-valuation.service';
import type { StockValuationSource } from '../stock-valuation/stock-valuation.source';
import { createLoaderHarness, type LoaderHarness } from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: LoaderHarness;
const stockLinesByBill = new Map<string, string[]>();
const stockSource: StockValuationSource = {
  activate: vi.fn().mockResolvedValue({ adjustmentId: randomUUID() }),
  stockBillLineIds: vi.fn<StockValuationSource['stockBillLineIds']>((_tx, _scope, billId) =>
    Promise.resolve(stockLinesByBill.get(billId) ?? []),
  ),
};

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
}, 180_000);

afterAll(async () => {
  await h?.stop();
});

async function lineIdsFor(
  scope: { tenantId: string; organizationId: string },
  billId: string,
): Promise<string[]> {
  return h.db
    .select({ id: vendorBillLines.id })
    .from(vendorBillLines)
    .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, billId)))
    .orderBy(asc(vendorBillLines.lineNo))
    .then((rows) => rows.map((row) => row.id));
}

async function loadEvent(scope: { tenantId: string; organizationId: string }, eventId: string) {
  return withTx(h.db, scope, systemActor('vendor-bill-stock-test'), async (tx) => {
    const [row] = await tx
      .select()
      .from(postingEvents)
      .where(scoped(scope).where(postingEvents, eq(postingEvents.id, eventId)));
    if (!row) throw new Error(`event ${eventId} not found`);
    const loader = h.loaders.loaderFor(row.event);
    if (!loader) throw new Error(`no loader for ${row.event}`);
    return loader.load(tx, scope, row);
  });
}

describe('vendor bill stock lines', () => {
  it('L1 without a source every bill line remains an expense line', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-11-10',
      lines: [
        { net: '100.00', vat: '13.00', creditable: true },
        { net: '200.00', vat: '26.00', creditable: false },
      ],
    });

    const loaded = await loadEvent(w.scope, bill.eventId);

    expect(loaded?.components.filter((component) => component.key === 'expense')).toHaveLength(2);
    expect(loaded?.components.some((component) => component.key === 'grni_clearing')).toBe(false);
  });

  it('L2 a stock line debits GRNI at its expense amount and keeps its tax and TDS components', async () => {
    const service = h.moduleRef.get(GlStockValuationService);
    service.registerSource(stockSource);
    const w = await h.newWorld();
    await h.seedBooks(w);
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-11-10',
      lines: [
        { net: '100.00', vat: '13.00', creditable: true },
        { accountId: null, net: '200.00', vat: '26.00', creditable: false, tds: '3.00' },
      ],
    });
    const lineIds = await lineIdsFor(w.scope, bill.billId);
    stockLinesByBill.set(bill.billId, [lineIds[1]!]);

    const loaded = await loadEvent(w.scope, bill.eventId);
    const stockComponents = loaded?.components.filter(
      (component) => component.dims?.taxCodeId === w.taxCodeNonCreditable,
    );

    expect(
      stockComponents?.map((component) => ({
        key: component.key,
        amount: component.amount,
        link: component.link,
        dims: component.dims,
      })),
    ).toEqual([
      {
        key: 'grni_clearing',
        amount: '226.00',
        link: undefined,
        dims: { openItemId: bill.openItemId, taxCodeId: w.taxCodeNonCreditable },
      },
    ]);
    expect(loaded?.components.find((component) => component.key === 'tds')).toMatchObject({
      amount: '3.00',
      dims: { openItemId: bill.openItemId, withholdingCodeId: w.withholdingCodeId },
    });
    expect(
      loaded?.components.some(
        (component) =>
          component.key === 'expense' && component.dims?.taxCodeId === w.taxCodeNonCreditable,
      ),
    ).toBe(false);
    expect(new Dec(stockComponents?.[0]?.amount ?? '0').eq('226.00')).toBe(true);
  });

  it('L3 voiding a stock bill reverses GRNI clearing', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-11-10',
      lines: [{ accountId: null, net: '200.00', vat: '26.00', creditable: false }],
    });
    const [lineId] = await lineIdsFor(w.scope, bill.billId);
    stockLinesByBill.set(bill.billId, [lineId!]);
    const voided = await h.voidBill(w, bill.billId, '2026-11-20');

    const loaded = await loadEvent(w.scope, voided.eventId);
    expect(loaded?.components).toEqual([
      expect.objectContaining({ key: 'grni_clearing', amount: '226.00' }),
    ]);

    const preview = await h.preview.previewPosting(w.scope, loaded!);
    expect(preview).toMatchObject({ ok: true });
    if (!preview.ok) throw new Error(`preview failed: ${preview.code}`);
    expect(
      preview.lines.map(({ accountCode, side, amountNpr }) => ({ accountCode, side, amountNpr })),
    ).toEqual([
      { accountCode: 'R-vendor_advances', side: 'debit', amountNpr: '226.00' },
      { accountCode: 'R-grni', side: 'credit', amountNpr: '226.00' },
    ]);
  });
});
