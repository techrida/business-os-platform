// Renew and end of a recurring order (P7 C21): two money commands over a confirmed order, built on the amendment's
// helpers (cr-amendment.ts) instead of applyChangeRequestAmendment, which needs a change request. Same lock order
// (the order, then its planned schedule lines, then writes), same tax-bucket maths (VAT once per tax code) and the same
// rule: the live schedule lines add up to the order total, which the 0020 trigger re-checks at commit, so the total and
// the lines always move by the same amount in one transaction.
import {
  billingScheduleLines,
  salesOrderLines,
  salesOrders,
  salesOrderTaxSummary,
  scoped,
} from '@bos/db';
import { allocateLargestRemainder, amountNpr, Dec, type TaxCode } from '@bos/money-rules';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import type { TxScope } from '../../../platform/db/tx';
import { loadTaxCodePeriods } from '../../quotations/pricing/tax-codes.resolver';
import { lumpLine } from '../../sales-classification/classification';
import {
  billedOnCode,
  bucketVat,
  type CrAmendmentDeps,
  movedTotals,
  pickTaxRow,
} from '../cr-amendment';
import { splitLastTakesRest } from './recurrence-lines';

type OrderRow = typeof salesOrders.$inferSelect;
type TaxRow = typeof salesOrderTaxSummary.$inferSelect;
type LineRow = typeof billingScheduleLines.$inferSelect;

const money = (v: Dec): string => v.toFixed(2);
const conflict = (code: string, message: string) => new ConflictException({ code, message });

export interface AppendTermInput {
  salesOrderId: string;
  /** Pre-VAT amount of one period. */
  periodAmount: string;
  /** The new lines, in order: label and planned date (seq is given here). */
  periods: { label: string; plannedDate: string }[];
}

interface Opened {
  order: OrderRow;
  row: TaxRow;
  taxCode: TaxCode;
  taxPeriodIds: string[];
  lines: LineRow[];
  lockedIds: ReadonlySet<string>;
}

/** The shared opening: lock the order and its planned lines, read the order, its one tax row and every line. */
async function open(
  deps: CrAmendmentDeps,
  tx: DbTransaction,
  scope: TxScope,
  salesOrderId: string,
): Promise<Opened> {
  const locked = await deps.ledger.lockForMoneyCommand(tx, scope, [
    { rank: 'sales_order', ids: [salesOrderId], table: salesOrders },
  ]);
  const orderId = (locked.sales_order ?? [])[0];
  if (orderId === undefined) {
    throw new NotFoundException({ code: 'not_found', message: 'Sales order not found' });
  }
  const planned = await tx
    .select({ id: billingScheduleLines.id })
    .from(billingScheduleLines)
    .where(
      scoped(scope).where(
        billingScheduleLines,
        and(
          eq(billingScheduleLines.salesOrderId, orderId),
          eq(billingScheduleLines.status, 'planned'),
        ),
      ),
    );
  const lockedIds = new Set(
    planned.length === 0
      ? []
      : ((
          await deps.ledger.lockForMoneyCommand(tx, scope, [
            {
              rank: 'schedule_line',
              ids: planned.map((l) => l.id),
              table: billingScheduleLines,
            },
          ])
        ).schedule_line ?? []),
  );
  const [order] = await tx
    .select()
    .from(salesOrders)
    .where(scoped(scope).where(salesOrders, eq(salesOrders.id, orderId)));
  if (order === undefined) {
    throw new NotFoundException({ code: 'not_found', message: 'Sales order not found' });
  }
  if (order.status !== 'confirmed') {
    throw conflict('sales_order_not_open', `A ${order.status} sales order cannot be amended`);
  }
  const taxRows = await tx
    .select()
    .from(salesOrderTaxSummary)
    .where(
      scoped(scope).where(salesOrderTaxSummary, eq(salesOrderTaxSummary.salesOrderId, orderId)),
    );
  const row = pickTaxRow(taxRows, undefined);
  const periods = await loadTaxCodePeriods(tx, scope.tenantId, [row.taxCodeId]);
  const period = periods.find((p) => p.id === row.taxCodeId);
  if (period === undefined) throw new Error(`tax code ${row.taxCodeId} has no period row`);
  const taxCode: TaxCode = {
    code: period.code,
    kind: period.kind,
    rateBp: period.rateBp,
    creditable: period.creditable,
    effectiveFrom: period.effectiveFrom,
    effectiveTo: period.effectiveTo,
  };
  const lines = await tx
    .select()
    .from(billingScheduleLines)
    .where(
      scoped(scope).where(billingScheduleLines, eq(billingScheduleLines.salesOrderId, orderId)),
    )
    .orderBy(asc(billingScheduleLines.seq));
  return { order, row, taxCode, taxPeriodIds: periods.map((p) => p.id), lines, lockedIds };
}

/** The tax summary row and the order's money columns after the move, the order under its version. */
async function writeOrder(
  deps: CrAmendmentDeps,
  tx: DbTransaction,
  scope: TxScope,
  opened: Opened,
  totals: ReturnType<typeof movedTotals>,
  newBase: Dec,
  newTax: Dec,
): Promise<void> {
  const { order, row } = opened;
  const moved = await tx
    .update(salesOrderTaxSummary)
    .set({ base: money(newBase), tax: money(newTax) })
    .where(scoped(scope).where(salesOrderTaxSummary, eq(salesOrderTaxSummary.id, row.id)))
    .returning({ id: salesOrderTaxSummary.id });
  if (moved.length === 0) {
    throw new Error(`tax summary row ${row.id} vanished under the order lock`);
  }
  await updateVersioned(tx, salesOrders, order.id, order.version, {
    subtotal: money(totals.subtotal),
    taxableAmount: money(totals.taxable),
    taxAmount: money(totals.taxAmount),
    total: money(totals.total),
    amountNpr: money(
      amountNpr({ total: totals.total, currency: order.currency, fxRate: order.fxRate }),
    ),
    updatedAt: deps.clock(),
  });
}

/** Locks the order and its planned lines, grows the order by the term, appends one sales order line and the dated lines. */
export async function appendRecurrenceTerm(
  deps: CrAmendmentDeps,
  tx: DbTransaction,
  scope: TxScope,
  input: AppendTermInput,
): Promise<{ firstSeq: number }> {
  const opened = await open(deps, tx, scope, input.salesOrderId);
  const { order, row, taxCode, lines } = opened;
  const count = input.periods.length;
  const added = new Dec(input.periodAmount).times(count);
  const newBase = new Dec(row.base).plus(added);
  const newTax = bucketVat(newBase, taxCode);
  const taxDelta = newTax.minus(row.tax);
  const inclusive = added.plus(taxDelta);
  const totals = movedTotals(order, added, taxDelta);
  const amounts = splitLastTakesRest(money(inclusive), count);
  const newNpr = amountNpr({ total: totals.total, currency: order.currency, fxRate: order.fxRate });
  const addedNpr = newNpr.minus(order.amountNpr);
  if (addedNpr.lt(new Dec('0.01').times(count))) {
    throw conflict(
      'invalid_transition',
      'The renewal NPR amount is too small for its billing periods.',
    );
  }
  const nprs = splitLastTakesRest(money(addedNpr), count);

  const soLines = await tx
    .select({ lineNo: salesOrderLines.lineNo, uom: salesOrderLines.uom })
    .from(salesOrderLines)
    .where(scoped(scope).where(salesOrderLines, eq(salesOrderLines.salesOrderId, order.id)))
    .orderBy(asc(salesOrderLines.lineNo));
  const lineNo = soLines.reduce((max, l) => Math.max(max, l.lineNo), 0) + 1;
  const firstSeq = lines.reduce((max, l) => Math.max(max, l.seq), 0) + 1;
  const own = {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    salesOrderId: order.id,
  };

  await writeOrder(deps, tx, scope, opened, totals, newBase, newTax);
  const first = input.periods[0]!;
  const last = input.periods[count - 1]!;
  // 0911 freezes the lines of a confirmed order; an amendment is the one writer allowed to add one (P7 C27).
  await tx.execute(sql`SELECT set_config('bos.order_amendment', 'on', true)`);
  await tx.insert(salesOrderLines).values({
    ...own,
    lineNo,
    description: `Renewal: ${first.label} to ${last.label}`.slice(0, 200),
    ...lumpLine(order.supplyType),
    uom: soLines[0]?.uom ?? 'lot',
    quantity: '1.0000',
    unitPrice: money(added),
    taxCodeId: row.taxCodeId,
    gross: money(added),
    discountAlloc: '0.00',
    taxable: money(added),
  });
  // Off again at once: nothing else in this transaction may change the order's lines.
  await tx.execute(sql`SELECT set_config('bos.order_amendment', 'off', true)`);
  await tx.insert(billingScheduleLines).values(
    input.periods.map((p, i) => ({
      ...own,
      seq: firstSeq + i,
      label: p.label,
      trigger: 'date' as const,
      percent: null,
      amount: amounts[i]!,
      amountNpr: nprs[i]!,
      plannedDate: p.plannedDate,
      status: 'planned' as const,
    })),
  );
  return { firstSeq };
}

/** Locks the order and its planned lines, cancels every planned 'date' line, shrinks the order by their amounts. */
export async function cancelRecurrenceLines(
  deps: CrAmendmentDeps,
  tx: DbTransaction,
  scope: TxScope,
  input: { salesOrderId: string },
): Promise<{ cancelledSeqs: number[] }> {
  const opened = await open(deps, tx, scope, input.salesOrderId);
  const { order, row, lines, lockedIds } = opened;
  const planned = lines.filter(
    (l) => l.trigger === 'date' && l.status === 'planned' && lockedIds.has(l.id),
  );
  if (planned.length === 0) return { cancelledSeqs: [] };
  const removed = planned.reduce((sum, l) => sum.plus(l.amount), new Dec(0));
  const retained = new Dec(order.total).minus(removed);
  if (retained.lte(0)) {
    throw conflict(
      'invalid_transition',
      'Ending would leave nothing on the order; cancel the order instead.',
    );
  }
  const billed = await billedOnCode(tx, scope, order.id, opened.taxPeriodIds);
  const baseLeft = new Dec(row.base).minus(billed.base);
  const taxLeft = new Dec(row.tax).minus(billed.tax);
  const unbilledRetained = retained.minus(billed.base).minus(billed.tax);
  if (
    baseLeft.lt(0) ||
    taxLeft.lt(0) ||
    unbilledRetained.lt(0) ||
    unbilledRetained.gt(baseLeft.plus(taxLeft))
  ) {
    throw conflict(
      'invalid_transition',
      'The remaining periods cannot cover amounts already invoiced.',
    );
  }
  // Keep the issued invoice split intact. Allocate surviving unbilled lines by the same
  // component weights and rounding rule as invoiceSlice, using the amended tax bucket.
  const shares = allocateLargestRemainder(unbilledRetained, [baseLeft, taxLeft]);
  const newBase = billed.base.plus(shares[0]!);
  const newTax = billed.tax.plus(shares[1]!);
  const totals = movedTotals(order, newBase.minus(row.base), newTax.minus(row.tax));
  await writeOrder(deps, tx, scope, opened, totals, newBase, newTax);
  for (const line of planned) {
    const moved = await tx
      .update(billingScheduleLines)
      .set({ status: 'cancelled', version: line.version + 1, updatedAt: deps.clock() })
      .where(
        scoped(scope).where(
          billingScheduleLines,
          and(
            eq(billingScheduleLines.id, line.id),
            eq(billingScheduleLines.status, 'planned'),
            eq(billingScheduleLines.version, line.version),
          ),
        ),
      )
      .returning({ id: billingScheduleLines.id });
    if (moved.length === 0) {
      throw conflict('schedule_line_not_planned', 'A schedule line was changed by someone else');
    }
  }
  return { cancelledSeqs: planned.map((l) => l.seq) };
}
