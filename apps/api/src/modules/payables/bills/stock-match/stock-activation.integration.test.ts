// Integration tests of the stock valuation opening entry (P7 unit S27), against the real database and services.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { stockAdjustments } from '@bos/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createS27Fixture,
  httpErrorOf,
  type S27Fixture,
} from './test/stock-match.fixture';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

let f: S27Fixture;

beforeAll(async () => {
  f = await createS27Fixture();
}, 240_000);

afterAll(async () => {
  if (f) await f.stop();
});

describe('stock valuation activation', () => {
  it('A1 case 1: stock billed and expensed in these books credits the expense account', async () => {
    const w = await f.newWorld();
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '1',
      unitPrice: '100.00',
      receivedAt: '2026-10-01',
    });
    await w.bill({
      poId: r.poId,
      invoiceDate: '2026-10-02',
      lines: [
        {
          poLineId: r.poLineId,
          quantity: '1',
          unitPrice: '100.00',
          accountId: w.w.expenseAccountId,
        },
      ],
    });
    await w.startValuation('2026-11-01');
    const adjustmentId = await w.activationId();
    const lines = await w.activationLines(adjustmentId);
    expect(lines).toEqual([
      {
        itemId: w.items.CAB,
        quantityDelta: '0.0000',
        valueNpr: '100.00',
        openingCase: 'billed_expensed',
        expenseAccountId: w.w.expenseAccountId,
      },
    ]);
    await w.approveAdjustment(adjustmentId);
    await w.sell(w.items.CAB, '1', '2026-11-05');
    expect(await w.balances()).toEqual({
      inventory: '0.00',
      grni: '0.00',
      expense: '100.00',
      equity: '0.00',
    });
  });

  it('A2 case 1 with a lot partly billed before the start date', async () => {
    const w = await f.newWorld();
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '2',
      unitPrice: '100.00',
      receivedAt: '2026-10-01',
    });
    await w.bill({
      poId: r.poId,
      invoiceDate: '2026-10-02',
      lines: [
        {
          poLineId: r.poLineId,
          quantity: '1',
          unitPrice: '100.00',
          accountId: w.w.expenseAccountId,
        },
      ],
    });
    await w.startValuation('2026-11-01');
    const adjustmentId = await w.activationId();
    const lines = await w.activationLines(adjustmentId);
    expect(lines).toEqual([
      {
        itemId: w.items.CAB,
        quantityDelta: '0.0000',
        valueNpr: '100.00',
        openingCase: 'billed_expensed',
        expenseAccountId: w.w.expenseAccountId,
      },
      {
        itemId: w.items.CAB,
        quantityDelta: '0.0000',
        valueNpr: '100.00',
        openingCase: 'unbilled',
        expenseAccountId: null,
      },
    ]);
    await w.approveAdjustment(adjustmentId);
    await w.sell(w.items.CAB, '2', '2026-11-05');
    expect(await w.balances()).toEqual({
      inventory: '0.00',
      grni: '100.00',
      expense: '200.00',
      equity: '0.00',
    });

    await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-06',
      lines: [
        { poLineId: r.poLineId, quantity: '1', unitPrice: '100.00', accountId: null },
      ],
    });
    const after = await w.balances();
    expect(after.grni).toBe('0.00');
    expect(after.expense).toBe('200.00');
  });

  it('A3 case 2: stock billed before the books begin credits opening equity', async () => {
    const w = await f.newWorld();
    await w.run((tx) =>
      f.stock.postIn(
        tx,
        w.scope,
        w.actorOf('founder'),
        {
          sourceType: 'stock_adjustment',
          sourceId: randomUUID(),
          occurredOn: '2026-09-30',
        },
        [
          {
            sourceLineId: randomUUID(),
            movementType: 'adjustment_in',
            itemId: w.items.CAB,
            place: {
              warehouseId: w.warehouseId,
              locationId: w.mainLocationId,
              batchId: null,
            },
            quantity: '1',
            valueNpr: '100.00',
          },
        ],
      ),
    );
    await w.startValuation('2026-11-01');
    const adjustmentId = await w.activationId();
    const lines = await w.activationLines(adjustmentId);
    expect(lines).toEqual([
      {
        itemId: w.items.CAB,
        quantityDelta: '0.0000',
        valueNpr: '100.00',
        openingCase: 'billed_before_books',
        expenseAccountId: null,
      },
    ]);
    await w.approveAdjustment(adjustmentId);
    expect(await w.balances()).toEqual({
      inventory: '100.00',
      grni: '0.00',
      expense: '0.00',
      equity: '100.00',
    });
  });

  it('A4 case 3: stock received and not billed credits receipt clearing', async () => {
    const w = await f.newWorld();
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '1',
      unitPrice: '100.00',
      receivedAt: '2026-10-01',
    });
    await w.startValuation('2026-11-01');
    const adjustmentId = await w.activationId();
    const lines = await w.activationLines(adjustmentId);
    expect(lines).toEqual([
      {
        itemId: w.items.CAB,
        quantityDelta: '0.0000',
        valueNpr: '100.00',
        openingCase: 'unbilled',
        expenseAccountId: null,
      },
    ]);
    await w.approveAdjustment(adjustmentId);
    expect(await w.balances()).toEqual({
      inventory: '100.00',
      grni: '100.00',
      expense: '0.00',
      equity: '0.00',
    });

    await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-03',
      lines: [
        { poLineId: r.poLineId, quantity: '1', unitPrice: '100.00', accountId: null },
      ],
    });
    expect(await w.balances()).toEqual({
      inventory: '100.00',
      grni: '0.00',
      expense: '0.00',
      equity: '0.00',
    });
    const clearing = await w.closeCheck('2026-11-30');
    expect(clearing.receiptClearing.some((row) => row.receiptId === r.receiptId)).toBe(false);
  });

  it('A5 case 4: goods received, not billed and already used debit expense', async () => {
    const w = await f.newWorld();
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '2',
      unitPrice: '100.00',
      receivedAt: '2026-10-01',
    });
    await w.bill({
      poId: r.poId,
      invoiceDate: '2026-10-02',
      lines: [
        {
          poLineId: r.poLineId,
          quantity: '1',
          unitPrice: '100.00',
          accountId: w.w.expenseAccountId,
        },
      ],
    });
    await w.sell(w.items.CAB, '2', '2026-10-10');
    await w.startValuation('2026-11-01');
    const adjustmentId = await w.activationId();
    const lines = await w.activationLines(adjustmentId);
    expect(lines).toEqual([
      {
        itemId: w.items.CAB,
        quantityDelta: '0.0000',
        valueNpr: '100.00',
        openingCase: 'unbilled_used',
        expenseAccountId: w.w.expenseAccountId,
      },
    ]);
    await w.approveAdjustment(adjustmentId);
    expect(await w.balances()).toEqual({
      inventory: '0.00',
      grni: '100.00',
      expense: '200.00',
      equity: '0.00',
    });

    await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-03',
      lines: [
        { poLineId: r.poLineId, quantity: '1', unitPrice: '100.00', accountId: null },
      ],
    });
    const after = await w.balances();
    expect(after.grni).toBe('0.00');
    expect(after.expense).toBe('200.00');
  });

  it('A6 a receipt on or after the start date clears through its bill', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const emptyId = await w.activationId();
    expect(await w.activationLines(emptyId)).toEqual([]);
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '1',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    expect(await w.balances()).toEqual({
      inventory: '100.00',
      grni: '100.00',
      expense: '0.00',
      equity: '0.00',
    });
    await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-03',
      lines: [
        {
          poLineId: r.poLineId,
          quantity: '1',
          unitPrice: '110.00',
          taxCodeId: w.w.taxCodeCreditable,
          accountId: null,
        },
      ],
    });
    expect(await w.balances()).toEqual({
      inventory: '110.00',
      grni: '0.00',
      expense: '0.00',
      equity: '0.00',
    });
  });

  it('A7 with no stock before the date the entry is an empty draft', async () => {
    const w = await f.newWorld({ items: false, links: false });
    const started = (await w.startValuation('2026-11-01')) as { startDate: string };
    expect(started.startDate).toBe('2026-11-01');
    const rows = await w.rows<{
      id: string;
      source: string;
      status: string;
      occurred_on: string;
    }>(
      sql`SELECT id, source, status, occurred_on FROM app.stock_adjustments
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: 'activation',
      status: 'draft',
      occurred_on: '2026-11-01',
    });
    expect(await w.activationLines(rows[0]!.id)).toEqual([]);
    const audits = await w.ownerRows<{
      action: string;
      entity_type: string;
      entity_id: string;
      after: Record<string, unknown>;
    }>(
      `SELECT action, entity_type, entity_id, after FROM audit.audit_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND action = 'inventory.stock.valuation_started'`,
      [w.scope.tenantId, w.scope.organizationId],
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      entity_type: 'stock_adjustments',
      entity_id: rows[0]!.id,
      after: { startDate: '2026-11-01', lineCount: 0, totalValueNpr: '0.00' },
    });
  });

  it('A8 activation refuses without a warehouse and when goods used have no account', async () => {
    const noWarehouse = await f.newWorld({ warehouse: false });
    const first = await httpErrorOf(noWarehouse.startValuation('2026-11-01'));
    expect(first.getStatus()).toBe(409);
    expect(first.getResponse()).toMatchObject({
      code: 'conflict',
      message: 'Add a warehouse before starting stock valuation.',
    });
    const firstBooks = await noWarehouse.rows<{ stock_valuation_start_date: string | null }>(
      sql`SELECT stock_valuation_start_date FROM app.gl_books
           WHERE tenant_id = ${noWarehouse.scope.tenantId}
             AND organization_id = ${noWarehouse.scope.organizationId}`,
    );
    expect(firstBooks[0]?.stock_valuation_start_date).toBeNull();

    const w = await f.newWorld();
    await w.receive({
      item: w.items.CAB,
      quantity: '1',
      unitPrice: '100.00',
      receivedAt: '2026-10-01',
    });
    await w.sell(w.items.CAB, '1', '2026-10-10');
    const second = await httpErrorOf(w.startValuation('2026-11-01'));
    expect(second.getStatus()).toBe(409);
    expect(second.getResponse()).toMatchObject({
      code: 'conflict',
      message:
        'Item CAB: goods received before 2026-11-01 and already used are not billed, and no bill names an expense account for this item. Bill one of its receipts before 2026-11-01, or ask Finance for the opening entry.',
    });
    const books = await w.rows<{ stock_valuation_start_date: string | null }>(
      sql`SELECT stock_valuation_start_date FROM app.gl_books
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}`,
    );
    expect(books[0]?.stock_valuation_start_date).toBeNull();
  });
});
