import { randomUUID } from 'node:crypto';

import type { PostingEventV2 } from '@bos/contracts';
import { postingEvents, scoped, vendorBillLines } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { GlStockValuationService } from '../stock-valuation/gl-stock-valuation.service';
import type { StockValuationSource } from '../stock-valuation/stock-valuation.source';
import {
  CATEGORY_ID,
  PEOPLE_EMPLOYEE_ID,
  configureOtherLanesFixture,
  grniNet,
  linkAccount,
  peopleEvent,
  supplyEvent,
} from './test/other-lanes-fixture';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: LoaderHarness;
let w: World;
let inventoryAccountId: string;
const stockLinesByBill = new Map<string, string[]>();
const stockSource: StockValuationSource = {
  activate: vi.fn().mockResolvedValue({ adjustmentId: randomUUID() }),
  stockBillLineIds: vi.fn<StockValuationSource['stockBillLineIds']>((_tx, _scope, billId) =>
    Promise.resolve(stockLinesByBill.get(billId) ?? []),
  ),
};

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
  w = await h.newWorld();
  await h.seedBooks(w);
  configureOtherLanesFixture(h.db);
  inventoryAccountId = await linkAccount(w, 'catalog_category', CATEGORY_ID, 'inventory', 'INV-1');
  await linkAccount(w, 'catalog_category', CATEGORY_ID, 'cogs', 'COGS-1');
  await linkAccount(w, 'catalog_category', CATEGORY_ID, 'stock_adjustment', 'ADJ-1');
  h.moduleRef.get(GlStockValuationService).registerSource(stockSource);
}, 180_000);

afterAll(async () => {
  await h?.stop();
});

async function preview(event: PostingEventV2) {
  const result = await h.preview.previewPosting(w.scope, event);
  if (!result.ok) throw new Error(`preview failed: ${result.code}`);
  const debit = result.lines.reduce(
    (sum, line) => (line.side === 'debit' ? sum.plus(new Dec(line.amountNpr)) : sum),
    new Dec(0),
  );
  const credit = result.lines.reduce(
    (sum, line) => (line.side === 'credit' ? sum.plus(new Dec(line.amountNpr)) : sum),
    new Dec(0),
  );
  expect(debit.toFixed(2)).toBe(credit.toFixed(2));
  expect(debit.toFixed(2)).toBe(result.totalNpr);
  expect(result.lines.length).toBeGreaterThanOrEqual(2);
  return result.lines;
}

async function billEvent(billId: string, eventId: string): Promise<PostingEventV2> {
  return withTx(h.db, w.scope, systemActor('other-lanes-preview'), async (tx) => {
    const [row] = await tx
      .select()
      .from(postingEvents)
      .where(scoped(w.scope).where(postingEvents, eq(postingEvents.id, eventId)));
    if (!row) throw new Error(`posting event ${eventId} not found`);
    const loader = h.loaders.loaderFor('vendor_bill_posted');
    if (!loader) throw new Error('vendor bill loader is not registered');
    const event = await loader.load(tx, w.scope, row);
    if (!event || event.sourceId !== billId) throw new Error(`bill ${billId} did not load`);
    return event;
  });
}

describe('other-lane posting previews', () => {
  it.each([
    {
      name: 'a receipt',
      event: () =>
        supplyEvent('supply.goods_receipt.confirmed', [{ key: 'inventory', amount: '100.00' }]),
    },
    {
      name: 'each variance component',
      event: () =>
        supplyEvent('supply.bill_variance.posted', [
          { key: 'stock_up', amount: '100.00' },
          { key: 'stock_down', amount: '100.00' },
          { key: 'ppv_loss', amount: '100.00' },
          { key: 'ppv_gain', amount: '100.00' },
        ]),
    },
    {
      name: 'a dispatch',
      event: () => supplyEvent('supply.dispatch.confirmed', [{ key: 'cogs', amount: '100.00' }]),
    },
    {
      name: 'a customer return',
      event: () =>
        supplyEvent('supply.customer_return.received', [
          { key: 'cogs_returned', amount: '100.00' },
        ]),
    },
    {
      name: 'both vendor return components',
      event: () =>
        supplyEvent('supply.vendor_return.dispatched', [
          { key: 'unbilled', amount: '100.00' },
          { key: 'billed', amount: '100.00' },
        ]),
    },
    {
      name: 'the stock adjustment cases',
      event: () =>
        supplyEvent('supply.stock.adjusted', [
          { key: 'gain', amount: '100.00' },
          { key: 'loss', amount: '100.00' },
          { key: 'landed_cost', amount: '100.00' },
          { key: 'opening_balance', amount: '100.00' },
          { key: 'opening_unbilled', amount: '100.00' },
          {
            key: 'opening_unbilled_used',
            amount: '100.00',
            ownerType: 'expense_account',
            ownerId: w.expenseAccountId,
          },
        ]),
    },
    {
      name: 'opening stock previously expensed',
      event: () =>
        supplyEvent('supply.stock.adjusted', [
          { key: 'opening_from_expense', amount: '100.00' },
          {
            key: 'opening_expense_credit',
            amount: '100.00',
            ownerType: 'expense_account',
            ownerId: w.expenseAccountId,
          },
        ]),
    },
    {
      name: 'stock issues',
      event: () =>
        supplyEvent('supply.stock_issue.confirmed', [
          { key: 'issue_project', amount: '100.00' },
          { key: 'issue_internal', amount: '100.00' },
          { key: 'issue_fixed_asset', amount: '100.00' },
        ]),
    },
  ])('P1 $name preview is balanced', async ({ event }) => {
    await preview(event());
  });

  it('P2 each People event previews a balanced journal', async () => {
    const claim = peopleEvent(
      'people.expense_claim.approved',
      [
        {
          key: 'expense',
          amount: '1500.00',
          link: { ownerType: 'expense_account', ownerId: w.expenseAccountId },
        },
      ],
      PEOPLE_EMPLOYEE_ID,
    );
    const claimLines = await preview(claim);
    expect(
      claimLines.map(({ accountCode, side, amountNpr }) => ({ accountCode, side, amountNpr })),
    ).toEqual([
      { accountCode: 'E-1', side: 'debit', amountNpr: '1500.00' },
      { accountCode: 'R-employee_payable', side: 'credit', amountNpr: '1500.00' },
    ]);

    await preview(
      peopleEvent(
        'people.advance.written_off',
        [{ key: 'advance_written_off', amount: '200.00' }],
        PEOPLE_EMPLOYEE_ID,
      ),
    );
  });

  it('P3 a receipt, its stock bill and the variance leave GRNI at zero', async () => {
    const receiptLines = await preview(
      supplyEvent('supply.goods_receipt.confirmed', [{ key: 'inventory', amount: '950.00' }]),
    );
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-11-10',
      lines: [{ accountId: null, net: '1000.00', vat: '130.00', creditable: true }],
    });
    const [line] = await h.db
      .select({ id: vendorBillLines.id })
      .from(vendorBillLines)
      .where(scoped(w.scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, bill.billId)));
    stockLinesByBill.set(bill.billId, [line!.id]);
    const billLines = await preview(await billEvent(bill.billId, bill.eventId));
    const varianceLines = await preview(
      supplyEvent('supply.bill_variance.posted', [{ key: 'ppv_loss', amount: '50.00' }]),
    );

    expect(grniNet([...receiptLines, ...billLines, ...varianceLines])).toBe('0.00');
    expect(billLines).toContainEqual(
      expect.objectContaining({ accountCode: 'R-grni', side: 'debit', amountNpr: '1000.00' }),
    );
    expect(billLines.some((line) => line.componentKey === 'expense')).toBe(false);
  });

  it('P4 a claim with an advance applied credits both roles', async () => {
    const lines = await preview(
      peopleEvent(
        'people.expense_claim.approved',
        [
          {
            key: 'expense',
            amount: '1500.00',
            link: { ownerType: 'expense_account', ownerId: w.expenseAccountId },
          },
          { key: 'advance_applied', amount: '500.00' },
        ],
        PEOPLE_EMPLOYEE_ID,
      ),
    );
    expect(
      lines.map(({ accountCode, side, amountNpr }) => ({ accountCode, side, amountNpr })),
    ).toEqual([
      { accountCode: 'E-1', side: 'debit', amountNpr: '1500.00' },
      { accountCode: 'R-employee_payable', side: 'credit', amountNpr: '1500.00' },
      { accountCode: 'R-employee_payable', side: 'debit', amountNpr: '500.00' },
      { accountCode: 'R-employee_advances', side: 'credit', amountNpr: '500.00' },
    ]);
  });

  it('P5 an advance written off moves the advance to the write-off expense', async () => {
    const lines = await preview(
      peopleEvent(
        'people.advance.written_off',
        [{ key: 'advance_written_off', amount: '200.00' }],
        PEOPLE_EMPLOYEE_ID,
      ),
    );
    expect(
      lines.map(({ accountCode, side, amountNpr }) => ({ accountCode, side, amountNpr })),
    ).toEqual([
      { accountCode: 'R-advance_write_off', side: 'debit', amountNpr: '200.00' },
      { accountCode: 'R-employee_advances', side: 'credit', amountNpr: '200.00' },
    ]);
  });

  it('P6 activation of stock already expensed credits its expense account', async () => {
    const lines = await preview(
      supplyEvent('supply.stock.adjusted', [
        { key: 'opening_from_expense', amount: '100.00' },
        {
          key: 'opening_expense_credit',
          amount: '100.00',
          ownerType: 'expense_account',
          ownerId: w.expenseAccountId,
        },
      ]),
    );
    expect(
      lines.map(({ accountCode, side, amountNpr }) => ({ accountCode, side, amountNpr })),
    ).toEqual([
      { accountCode: 'INV-1', side: 'debit', amountNpr: '100.00' },
      { accountCode: 'E-1', side: 'credit', amountNpr: '100.00' },
    ]);
    expect(lines.some((line) => line.accountCode === 'R-opening_balance_equity')).toBe(false);
  });

  it('P7 activation of billed stock credits opening equity', async () => {
    const lines = await preview(
      supplyEvent('supply.stock.adjusted', [{ key: 'opening_balance', amount: '100.00' }]),
    );
    expect(
      lines.map(({ accountCode, side, amountNpr }) => ({ accountCode, side, amountNpr })),
    ).toEqual([
      { accountCode: 'INV-1', side: 'debit', amountNpr: '100.00' },
      { accountCode: 'R-opening_balance_equity', side: 'credit', amountNpr: '100.00' },
    ]);
  });

  it('P8 activation of unbilled stock and its later bill leave GRNI at zero', async () => {
    const activationLines = await preview(
      supplyEvent('supply.stock.adjusted', [{ key: 'opening_unbilled', amount: '100.00' }]),
    );
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-11-10',
      lines: [{ accountId: null, net: '100.00', vat: '0.00' }],
    });
    const [line] = await h.db
      .select({ id: vendorBillLines.id })
      .from(vendorBillLines)
      .where(scoped(w.scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, bill.billId)));
    stockLinesByBill.set(bill.billId, [line!.id]);
    const billLines = await preview(await billEvent(bill.billId, bill.eventId));

    expect(grniNet([...activationLines, ...billLines])).toBe('0.00');
    expect(billLines).toContainEqual(
      expect.objectContaining({ accountCode: 'R-grni', side: 'debit', amountNpr: '100.00' }),
    );
  });

  it('P9 received, unbilled stock already used debits expense', async () => {
    const lines = await preview(
      supplyEvent('supply.stock.adjusted', [
        {
          key: 'opening_unbilled_used',
          amount: '100.00',
          ownerType: 'expense_account',
          ownerId: w.expenseAccountId,
        },
      ]),
    );
    expect(
      lines.map(({ accountCode, side, amountNpr }) => ({ accountCode, side, amountNpr })),
    ).toEqual([
      { accountCode: 'E-1', side: 'debit', amountNpr: '100.00' },
      { accountCode: 'R-grni', side: 'credit', amountNpr: '100.00' },
    ]);
    expect(lines.some((line) => line.accountId === inventoryAccountId)).toBe(false);
  });
});
