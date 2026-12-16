// Integration tests of bills against stock receipts (P7 unit S27), against the real database and real services.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { stockAdjustments } from '@bos/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createS27Fixture, httpErrorOf, type S27Fixture } from './test/stock-match.fixture';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

let f: S27Fixture;

beforeAll(async () => {
  f = await createS27Fixture();
}, 240_000);

afterAll(async () => {
  if (f) await f.stop();
});

describe('stock match integration', () => {
  it('I1 a stock line needs no expense account once valuation has started', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '10',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    const created = await w.createBill(
      {
        poId: r.poId,
        invoiceDate: '2026-11-03',
        lines: [{ poLineId: r.poLineId, quantity: '10', unitPrice: '100.00', accountId: null }],
      },
      { submit: false },
    );
    const line = await w.lineOf(created.billId);
    expect(line.stockMatched).toBe(true);
    expect(line.accountId).toBeNull();

    const error = await httpErrorOf(
      w.createBill(
        {
          invoiceDate: '2026-11-03',
          lines: [{ quantity: '1', unitPrice: '100.00', accountId: null }],
        },
        { submit: false },
      ),
    );
    expect(error.getStatus()).toBe(422);
    expect(error.getResponse()).toMatchObject({
      code: 'EXPENSE_ACCOUNT_INVALID',
      message: 'Line 1: choose the expense account this line is booked to.',
    });
  });

  it('I2 approval clears the receipt value, revalues stock on hand and posts the variance', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '10',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    await w.sell(w.items.CAB, '4', '2026-11-03');
    const billId = await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-04',
      lines: [
        {
          poLineId: r.poLineId,
          quantity: '10',
          unitPrice: '110.00',
          accountId: null,
          taxCodeId: w.w.taxCodeCreditable,
        },
      ],
    });
    const line = await w.lineOf(billId);
    expect(line.grniClearedNpr).toBe('1000.00');
    expect(line.varianceToStockNpr).toBe('60.00');
    expect(line.varianceToPpvNpr).toBe('40.00');

    const movements = await w.rows<{
      movement_type: string;
      source_type: string;
      value_npr: string;
    }>(
      sql`SELECT movement_type, source_type, value_npr FROM app.stock_movements
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND source_type = 'vendor_bill' AND source_id = ${billId} AND movement_type = 'revaluation'`,
    );
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({ movement_type: 'revaluation', value_npr: '60.00' });

    const events = await w.rows<{
      event: string;
      payload: {
        components: {
          key: string;
          amountNpr: string;
          link: { ownerType: string; ownerId: string };
        }[];
      };
    }>(
      sql`SELECT event, payload FROM app.posting_events
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND source_type = 'vendor_bill' AND source_id = ${billId}
             AND event = 'supply.bill_variance.posted'`,
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.payload.components).toMatchObject([
      {
        key: 'stock_up',
        amountNpr: '60.00',
        link: { ownerType: 'catalog_category', ownerId: w.categoryId },
      },
      {
        key: 'ppv_loss',
        amountNpr: '40.00',
        link: { ownerType: 'catalog_category', ownerId: w.categoryId },
      },
    ]);

    const audits = await w.ownerRows<{
      action: string;
      entity_type: string;
      entity_id: string;
      meta: Record<string, string>;
    }>(
      `SELECT action, entity_type, entity_id, meta FROM audit.audit_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND action = 'payables.bill.stock_matched' AND entity_id = $3`,
      [w.scope.tenantId, w.scope.organizationId, billId],
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      entity_type: 'vendor_bills',
      meta: { varianceToStockNpr: '60.00', varianceToPpvNpr: '40.00' },
    });

    const ids = await w.run((tx) => f.stockMatch.stockBillLineIds(tx, w.scope, billId));
    expect(ids).toEqual([line.id]);

    const bill = (await w.getBill(billId)) as {
      lines: { stockMatched: boolean; stockMatch: unknown }[];
    };
    expect(bill.lines[0]).toMatchObject({
      stockMatched: true,
      stockMatch: {
        grniClearedNpr: '1000.00',
        varianceToStockNpr: '60.00',
        varianceToPpvNpr: '40.00',
      },
    });
  });

  it('I3 a bill with no stock line is unchanged', async () => {
    const w = await f.newWorld();
    const billId = await w.bill({
      invoiceDate: '2026-11-03',
      lines: [
        {
          quantity: '1',
          unitPrice: '1000.00',
          taxCodeId: w.w.taxCodeCreditable,
          accountId: w.w.expenseAccountId,
        },
      ],
    });
    const line = await w.lineOf(billId);
    expect(line.stockMatched).toBe(false);
    expect(line.grniClearedNpr).toBeNull();
    expect(line.varianceToStockNpr).toBeNull();
    expect(line.varianceToPpvNpr).toBeNull();

    const movements = await w.rows<{ id: string }>(
      sql`SELECT id FROM app.stock_movements
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND source_type = 'vendor_bill' AND source_id = ${billId}`,
    );
    expect(movements).toHaveLength(0);
    const events = await w.rows<{ id: string }>(
      sql`SELECT id FROM app.posting_events
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND source_type = 'vendor_bill' AND source_id = ${billId}
             AND event = 'supply.bill_variance.posted'`,
    );
    expect(events).toHaveLength(0);
    const audits = await w.ownerRows<{ id: string }>(
      `SELECT id FROM audit.audit_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND action = 'payables.bill.stock_matched' AND entity_id = $3`,
      [w.scope.tenantId, w.scope.organizationId, billId],
    );
    expect(audits).toHaveLength(0);
  });

  it('I4 void undoes the revaluation and reverses the variance', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '10',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    await w.sell(w.items.CAB, '4', '2026-11-03');
    const before = await w.run((tx) => f.stock.coverage(tx, w.scope, [w.items.CAB]));
    const billId = await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-04',
      lines: [{ poLineId: r.poLineId, quantity: '10', unitPrice: '110.00', accountId: null }],
    });
    await w.voidBill(billId);

    const movements = await w.rows<{
      id: string;
      value_npr: string;
      reverses_movement_id: string | null;
    }>(
      sql`SELECT id, value_npr, reverses_movement_id FROM app.stock_movements
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND source_type = 'vendor_bill' AND source_id = ${billId}
             AND movement_type = 'revaluation'
           ORDER BY movement_seq`,
    );
    expect(movements).toHaveLength(2);
    expect(movements[0]!.value_npr).toBe('60.00');
    expect(movements[1]!.value_npr).toBe('-60.00');
    expect(movements[1]!.reverses_movement_id).toBe(movements[0]!.id);

    const reversed = await w.rows<{
      payload: { reverses: unknown; components?: unknown[] };
    }>(
      sql`SELECT payload FROM app.posting_events
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND source_type = 'vendor_bill' AND source_id = ${billId}
             AND event = 'supply.bill_variance.reversed'`,
    );
    expect(reversed).toHaveLength(1);
    expect(reversed[0]!.payload.reverses).toEqual({
      sourceType: 'vendor_bill',
      sourceId: billId,
      eventType: 'supply.bill_variance.posted',
    });
    expect(reversed[0]!.payload.components ?? []).toEqual([]);

    const after = await w.run((tx) => f.stock.coverage(tx, w.scope, [w.items.CAB]));
    expect(after[0]!.poolValueNpr).toBe(before[0]!.poolValueNpr);
  });

  it('I5 void is refused when the revalued stock has left', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '10',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    const billId = await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-03',
      lines: [{ poLineId: r.poLineId, quantity: '10', unitPrice: '110.00', accountId: null }],
    });
    await w.sell(w.items.CAB, '10', '2026-11-04');
    const error = await httpErrorOf(w.voidBill(billId));
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'conflict',
      message:
        'The price difference of this bill went into stock that has since left. Ask Finance to correct the stock value with an adjustment before voiding.',
    });
    const bill = (await w.getBill(billId)) as { status: string };
    expect(bill.status).toBe('approved');
  });

  it('I6 a replayed approval and a second bill clear nothing twice', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '10',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    await w.sell(w.items.CAB, '4', '2026-11-03');
    const billId = await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-04',
      lines: [{ poLineId: r.poLineId, quantity: '10', unitPrice: '110.00', accountId: null }],
    });
    await w.run((tx) => f.subject.onDecided(tx, billId, 'approved'));
    const revaluations = await w.rows<{ id: string }>(
      sql`SELECT id FROM app.stock_movements
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND source_type = 'vendor_bill' AND source_id = ${billId}
             AND movement_type = 'revaluation'`,
    );
    expect(revaluations).toHaveLength(1);
    const events = await w.rows<{ id: string }>(
      sql`SELECT id FROM app.posting_events
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND source_type = 'vendor_bill' AND source_id = ${billId}
             AND event = 'supply.bill_variance.posted'`,
    );
    expect(events).toHaveLength(1);

    const second = await w.createBill(
      {
        poId: r.poId,
        invoiceDate: '2026-11-05',
        lines: [{ poLineId: r.poLineId, quantity: '2', unitPrice: '100.00', accountId: null }],
      },
      { submit: false },
    );
    expect(second.status).toBe('variance');
    await w.approveException(second.billId);
    const reqId = await w.submitBill(second.billId);
    await w.approveBillRequest(reqId);
    const line = await w.lineOf(second.billId);
    expect(line.grniClearedNpr).toBe('0.00');
    expect(line.varianceToStockNpr).toBe('200.00');
    expect(line.varianceToPpvNpr).toBe('0.00');
  });

  it('I7 a bill dated before the start date is not a stock line', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '1',
      unitPrice: '100.00',
      receivedAt: '2026-10-20',
    });
    const billId = await w.bill({
      poId: r.poId,
      invoiceDate: '2026-10-25',
      lines: [
        {
          poLineId: r.poLineId,
          quantity: '1',
          unitPrice: '100.00',
          taxCodeId: w.w.taxCodeCreditable,
          accountId: w.w.expenseAccountId,
        },
      ],
    });
    const line = await w.lineOf(billId);
    expect(line.stockMatched).toBe(false);

    const error = await httpErrorOf(
      w.createBill(
        {
          poId: r.poId,
          invoiceDate: '2026-10-25',
          lines: [
            {
              poLineId: r.poLineId,
              quantity: '1',
              unitPrice: '100.00',
              taxCodeId: w.w.taxCodeCreditable,
              accountId: null,
            },
          ],
        },
        { submit: false },
      ),
    );
    expect(error.getStatus()).toBe(422);
    expect(error.getResponse()).toMatchObject({ code: 'EXPENSE_ACCOUNT_INVALID' });
  });

  it('I8 a draft saved before valuation started becomes a stock line at approval', async () => {
    const w = await f.newWorld();
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '10',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    const created = await w.createBill({
      poId: r.poId,
      invoiceDate: '2026-11-03',
      lines: [
        {
          poLineId: r.poLineId,
          quantity: '10',
          unitPrice: '100.00',
          taxCodeId: w.w.taxCodeCreditable,
          accountId: w.w.expenseAccountId,
        },
      ],
    });
    expect((await w.lineOf(created.billId)).stockMatched).toBe(false);
    await w.startValuation('2026-11-01');
    if (created.requestId === null) throw new Error('bill submit returned no request');
    await w.approveBillRequest(created.requestId);
    const line = await w.lineOf(created.billId);
    expect(line.stockMatched).toBe(true);
    expect(line.grniClearedNpr).toBe('1000.00');
    expect(line.varianceToStockNpr).toBe('0.00');
    expect(line.varianceToPpvNpr).toBe('0.00');
  });

  it('I9 the close check reports stock value, waiting adjustments and receipt clearing', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '10',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    const adjustmentId = randomUUID();
    await w.run((tx) =>
      tx.insert(stockAdjustments).values({
        id: adjustmentId,
        ...w.scope,
        reasonCode: 'correction',
        source: 'manual',
        sourceId: null,
        warehouseId: w.warehouseId,
        note: 'Manual adjustment',
        requestedBy: w.users.acct,
        occurredOn: '2026-11-03',
      }),
    );
    await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-04',
      lines: [{ poLineId: r.poLineId, quantity: '4', unitPrice: '100.00', accountId: null }],
    });

    const receiptNumber = (
      await w.rows<{ number: string }>(
        sql`SELECT number FROM app.receipts WHERE id = ${r.receiptId}`,
      )
    )[0]!.number;
    const early = await w.closeCheck('2026-11-03');
    expect(early.cutoffDate).toBe('2026-11-03');
    expect(early.stockValueNpr).toBe('1000.00');
    expect(early.unapprovedAdjustments).toEqual(
      expect.arrayContaining([
        {
          id: adjustmentId,
          number: null,
          status: 'draft',
          reasonCode: 'correction',
          totalValueNpr: '0.00',
        },
      ]),
    );
    expect(early.receiptClearing).toEqual([
      {
        receiptId: r.receiptId,
        receiptNumber,
        receivedOn: '2026-11-02',
        receivedValueNpr: '1000.00',
        clearedValueNpr: '0.00',
        balanceNpr: '1000.00',
      },
    ]);
    expect(early.receiptClearingTotalNpr).toBe('1000.00');

    const later = await w.closeCheck('2026-11-30');
    expect(later.stockValueNpr).toBe('1000.00');
    expect(later.receiptClearing).toEqual([
      {
        receiptId: r.receiptId,
        receiptNumber,
        receivedOn: '2026-11-02',
        receivedValueNpr: '1000.00',
        clearedValueNpr: '400.00',
        balanceNpr: '600.00',
      },
    ]);
    expect(later.receiptClearingTotalNpr).toBe('600.00');

    const beforeStart = await w.closeCheck('2026-10-31');
    expect(beforeStart.stockValueNpr).toBe('0.00');
    expect(beforeStart.receiptClearing).toEqual([]);
    expect(beforeStart.receiptClearingTotalNpr).toBe('0.00');
  });
});
