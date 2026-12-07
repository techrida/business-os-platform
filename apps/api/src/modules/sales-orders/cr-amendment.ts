import { lumpLine } from '../sales-classification/classification';
// Change-request amendment of a confirmed sales order (P5-U3 S2, lead decision option A: the CR amount is PRE-VAT,
// like quotation prices). The projects module calls it when a priced change request is approved; no HTTP route, so
// it runs in the caller's `tx` (no withTx) and never retries; a deadlock (40P01) is the caller's to retry with the
// whole transaction.
// Serves the NFRs:
// - "no double effects", per CHANGE REQUEST and whatever the actor: the ids are lowercased at entry (the audit lookup
//   compares text), the order row is locked FIRST, then the change request's advisory lock is taken and its one
//   `change_request.sales_order_amended` audit row (entity 'change_request', id = the CR id) is looked up with one
//   indexed audit.read_events call, in the same tx (a row written earlier in this tx counts too). Found for the same
//   order with the same request hash: the stored result (`replayed: true`); found for another order or with another
//   body: 422 `change_request_reused`, so a CR amends one order once. The advisory lock makes the check race-free
//   across orders: a second application of the CR waits on it, then reads (a new statement, READ COMMITTED) the first
//   one's committed row. (withIdempotency is not used: its key includes the actor id.) The per-order
//   `sales_order.cr_amended` row stays as the business record; it is no longer read here.
//   Pre-existing data: none (this code never ran outside tests), so older rows have no compatibility path.
// - "lock order": the sales order, then the CR advisory lock `cr_amendment:<tenant>:<cr id>` (nothing else takes it),
//   then the order's CURRENT planned schedule lines, read after the order lock (LedgerService.lockForMoneyCommand), as
//   markBillable and InvoiceDraftingService.draftFromSchedule take them. Every writer of an order's schedule lines
//   holds the order lock, so no planned line appears or moves after the read. The tenant audit-chain lock comes first
//   under the default withTx (chain, order, CR) and at the first audited write under `audit: 'lazy'` (order, CR,
//   chain): one CR applied concurrently by transactions of both modes can deadlock (40P01), the caller's to retry;
// - "amounts are exact": the order's tax bucket VAT is recomputed on the new bucket base with money-rules'
//   `computeTaxBuckets` (VAT once per tax code, C-2; the calculator priceDocument / priceInvoice use; priceSlice only
//   slices stored buckets and has no base -> VAT step), so the stored bucket VAT stays "rate x base" and the order keeps
//   taxable = subtotal - discount, total = taxable + tax, sum of live schedule lines = total (the 0020 trigger re-checks
//   at commit). The final remainder invoice (invoiceSlice's last slice) then takes exactly what is left.
// - billable, drafted and invoiced lines are never touched; a descope the planned lines cannot absorb changes nothing
//   and asks Finance for a credit note instead.
// There is no source_cr_id column: the CR id is in the audit meta (`sales_order.cr_amended`).
import {
  billingScheduleLines,
  invoices,
  invoiceTaxSummary,
  salesOrderLines,
  salesOrders,
  salesOrderTaxSummary,
  scoped,
} from '@bos/db';
import { amountNpr, computeTaxBuckets, Dec, toNpr, type TaxCode } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import type { Actor, TxScope } from '../../platform/db/tx';
import { canonicalSha256 } from '../../platform/hashing/canonical-json';
import { loadTaxCodePeriods } from '../quotations/pricing/tax-codes.resolver';
import type { DeliveryBillingDeps } from './delivery-billing';
import { TIME_BUDGET_LABEL } from './time-billing/time-budget';

/** The per-order audit action every application writes (the business record, meta {changeRequestId, mode, ...}). */
const AUDIT_ACTION = 'sales_order.cr_amended';
const AUDIT_ENTITY = 'sales_orders';
/** The CR-scoped audit row every application writes once: meta {salesOrderId, requestHash, result}, the replay record. */
const CR_APPLIED_ACTION = 'change_request.sales_order_amended';
const CR_AUDIT_ENTITY = 'change_request';
/** One page of the CR's audit rows: only this function writes them, one per CR. */
const CR_AUDIT_PAGE = 50;

export type CrDescopeMode = 'reduce_planned_lines' | 'credit_note';

export interface ChangeRequestAmendmentInput {
  salesOrderId: string;
  /** The approved change request: the replay key (one order per CR) and the audit meta. */
  changeRequestId: string;
  /** Signed, PRE-VAT, in the order's currency, at most 2 decimals, not zero. */
  priceDelta: string;
  /** Signed NPR equivalent as the CR recorded it; informational (audit and key body), the order's rate prices NPR. */
  priceDeltaNpr: string;
  /** The SO line description and the schedule line label of an increase. */
  label: string;
  /** Required when the order has several tax codes; must be one of the order's. */
  taxCodeId?: string | undefined;
  /** A descope reduces planned lines by default; `credit_note` always leaves the order and asks Finance. */
  descopeMode?: CrDescopeMode | undefined;
}

export type ChangeRequestAmendmentResult = (
  | { mode: 'appended'; scheduleLineSeq: number; salesOrderLineNo: number }
  | { mode: 'reduced_planned_lines'; touchedSeqs: number[] }
  | { mode: 'credit_note_required' }
) & {
  salesOrderId: string;
  /** True when the CR was applied to this order before (same body, any actor): nothing was written this time. */
  replayed: boolean;
};

/** Same deps as delivery billing: ledger locks, audit, the optional Finance notice and the clock. */
export type CrAmendmentDeps = DeliveryBillingDeps;

type StoredResult = DistributiveOmit<ChangeRequestAmendmentResult, 'replayed'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type OrderRow = typeof salesOrders.$inferSelect;
type TaxRow = typeof salesOrderTaxSummary.$inferSelect;
type LineRow = typeof billingScheduleLines.$inferSelect;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_MONEY = /^-?\d{1,16}(\.\d{1,2})?$/;
const ZERO = new Dec(0);
const money = (v: Dec): string => v.toFixed(2);

const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Sales order not found' });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const unprocessable = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });
const invalid = (message: string) => new BadRequestException({ code: 'invalid_request', message });

function parseInput(input: ChangeRequestAmendmentInput): ChangeRequestAmendmentInput {
  if (!UUID.test(input.salesOrderId)) throw invalid('salesOrderId: must be a uuid');
  if (!UUID.test(input.changeRequestId)) throw invalid('changeRequestId: must be a uuid');
  if (input.taxCodeId !== undefined && !UUID.test(input.taxCodeId)) {
    throw invalid('taxCodeId: must be a uuid');
  }
  if (!SIGNED_MONEY.test(input.priceDelta) || new Dec(input.priceDelta).isZero()) {
    throw invalid('priceDelta: a signed amount with at most 2 decimals, not zero');
  }
  if (!SIGNED_MONEY.test(input.priceDeltaNpr) || new Dec(input.priceDeltaNpr).isZero()) {
    throw invalid('priceDeltaNpr: a signed amount with at most 2 decimals, not zero');
  }
  if (new Dec(input.priceDelta).isNegative() !== new Dec(input.priceDeltaNpr).isNegative()) {
    throw invalid('priceDeltaNpr: must have the sign of priceDelta');
  }
  const label = input.label.trim();
  if (label.length < 1 || label.length > 200) throw invalid('label: 1 to 200 characters');
  if (
    input.descopeMode !== undefined &&
    input.descopeMode !== 'reduce_planned_lines' &&
    input.descopeMode !== 'credit_note'
  ) {
    throw invalid('descopeMode: reduce_planned_lines or credit_note');
  }
  // Canonical ids: the replay lookup and the request hash compare text, so one id in two cases must be one id.
  return {
    ...input,
    salesOrderId: input.salesOrderId.toLowerCase(),
    changeRequestId: input.changeRequestId.toLowerCase(),
    ...(input.taxCodeId !== undefined ? { taxCodeId: input.taxCodeId.toLowerCase() } : {}),
    label,
  };
}

/**
 * Applies an approved change request's PRE-VAT price delta to a confirmed order, in the caller's transaction.
 * - delta > 0: a new order line (qty 1, unit price = delta), the tax bucket and order totals grow, and a planned
 *   VAT-inclusive schedule line (seq max+1, trigger `manual`) is appended -> `appended`;
 * - delta < 0, unless `descopeMode` is `credit_note`: when the PLANNED lines cover the VAT-inclusive reduction (and no
 *   tax bucket would fall below what is already invoiced), the bucket and order totals shrink and planned lines are
 *   trimmed from the highest seq down; a line that reaches 0 is cancelled (its amount kept) -> `reduced_planned_lines`;
 * - otherwise nothing on the order changes and Finance is asked for a credit note -> `credit_note_required`.
 * 400 for a malformed input; 404 for an order outside the entity; 409 `sales_order_not_open` for an order that is not
 * confirmed; 422 `tax_code_required` when the order has several tax codes and none is named, `invalid_tax_code` when
 * the named one is not the order's; 422 `change_request_reused` when the CR id was applied before to another order, or
 * to this order with another body. The order version is bumped when the order changed; every mode writes one
 * `sales_order.cr_amended` audit row (meta {changeRequestId, mode, requestHash, result}) plus one
 * `change_request.sales_order_amended` row on the CR (meta {salesOrderId, requestHash, result}). A replay (same CR,
 * order and body, ids in any case, any actor) answers the stored result with `replayed: true`, before the status
 * check, so it still answers after the order closed.
 */
export async function applyChangeRequestAmendment(
  deps: CrAmendmentDeps,
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  raw: ChangeRequestAmendmentInput,
): Promise<ChangeRequestAmendmentResult> {
  const parsed = parseInput(raw);
  const requestHash = canonicalSha256(parsed).toString('hex');
  const locked = await deps.ledger.lockForMoneyCommand(tx, scope, [
    { rank: 'sales_order', ids: [parsed.salesOrderId], table: salesOrders },
  ]);
  const orderId = (locked.sales_order ?? [])[0];
  if (orderId === undefined) throw notFound();
  const input: ChangeRequestAmendmentInput = { ...parsed, salesOrderId: orderId };
  // Its own statement, before the lookup: under READ COMMITTED the lookup then sees a committed earlier application.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`cr_amendment:${scope.tenantId}:${input.changeRequestId}`}::text, 0))`,
  );
  const prior = await priorApplication(tx, scope, input.changeRequestId);
  if (prior !== null) {
    if (prior.salesOrderId !== orderId || prior.requestHash !== requestHash) {
      throw unprocessable(
        'change_request_reused',
        'This change request was already applied, to another sales order or with a different amount or label',
      );
    }
    return { ...prior.result, replayed: true };
  }
  const result = await amend(deps, tx, scope, actor, input, requestHash);
  await deps.audit.record(tx, {
    action: CR_APPLIED_ACTION,
    entityType: CR_AUDIT_ENTITY,
    entityId: input.changeRequestId,
    before: null,
    after: null,
    meta: { salesOrderId: orderId, requestHash, result },
  });
  return { ...result, replayed: false };
}

/**
 * The earlier application of `changeRequestId`, from the meta of its `change_request.sales_order_amended` audit row,
 * or null: one indexed audit.read_events page on the CR entity (bos_app reads the trail only through it). The caller
 * holds the CR advisory lock, so no application of this CR can commit between this read and its own write.
 */
async function priorApplication(
  tx: DbTransaction,
  scope: TxScope,
  changeRequestId: string,
): Promise<{ salesOrderId: string; requestHash: string; result: StoredResult } | null> {
  const { rows } = await tx.execute<{ action: string; meta: unknown }>(
    sql`SELECT action, meta
          FROM audit.read_events(${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
               ${CR_AUDIT_ENTITY}::text, ${changeRequestId}::text, NULL::timestamptz, NULL::timestamptz,
               NULL::bigint, ${CR_AUDIT_PAGE}::integer)`,
  );
  for (const event of rows) {
    if (event.action !== CR_APPLIED_ACTION) continue;
    const meta = event.meta as {
      salesOrderId?: unknown;
      requestHash?: unknown;
      result?: StoredResult;
    } | null;
    if (
      typeof meta?.salesOrderId === 'string' &&
      typeof meta.requestHash === 'string' &&
      meta.result !== undefined
    ) {
      return {
        salesOrderId: meta.salesOrderId,
        requestHash: meta.requestHash,
        result: meta.result,
      };
    }
  }
  return null;
}

/** The bucket's VAT on `base`, rounded once per tax code (money-rules' computeTaxBuckets). */
export function bucketVat(base: Dec, taxCode: TaxCode): Dec {
  return computeTaxBuckets([{ taxable: base, taxCode }]).buckets[0]!.vat;
}

async function amend(
  deps: CrAmendmentDeps,
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  input: ChangeRequestAmendmentInput,
  requestHash: string,
): Promise<StoredResult> {
  // The order row is locked by the caller; its planned lines are read now, under that lock, then locked.
  const orderId = input.salesOrderId;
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
  if (order === undefined) throw notFound();
  if (order.status !== 'confirmed') {
    throw conflict('sales_order_not_open', `A ${order.status} sales order cannot be amended`);
  }
  const taxRows = await tx
    .select()
    .from(salesOrderTaxSummary)
    .where(
      scoped(scope).where(salesOrderTaxSummary, eq(salesOrderTaxSummary.salesOrderId, orderId)),
    );
  const row = pickTaxRow(taxRows, input.taxCodeId);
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
  const ctx: AmendContext = {
    deps,
    tx,
    scope,
    actor,
    input,
    requestHash,
    order,
    row,
    taxCode,
    taxPeriodIds: periods.map((p) => p.id),
    lines,
  };

  const delta = new Dec(input.priceDelta);
  if (delta.gt(0)) return increase(ctx, delta);
  if (input.descopeMode !== 'credit_note') {
    const reduced = await reducePlannedLines(ctx, delta.abs(), lockedIds);
    if (reduced !== null) return reduced;
  }
  return askForCreditNote(ctx);
}

interface AmendContext {
  deps: CrAmendmentDeps;
  tx: DbTransaction;
  scope: TxScope;
  actor: Actor;
  input: ChangeRequestAmendmentInput;
  /** Hex sha256 of the parsed input's canonical JSON, kept in the audit meta to tell a replay from a reuse. */
  requestHash: string;
  order: OrderRow;
  row: TaxRow;
  taxCode: TaxCode;
  taxPeriodIds: string[];
  lines: LineRow[];
}

export function pickTaxRow(rows: readonly TaxRow[], taxCodeId: string | undefined): TaxRow {
  if (taxCodeId !== undefined) {
    const named = rows.find((r) => r.taxCodeId === taxCodeId);
    if (named === undefined) {
      throw unprocessable('invalid_tax_code', 'The tax code is not one of this sales order');
    }
    return named;
  }
  if (rows.length !== 1) {
    throw unprocessable(
      'tax_code_required',
      'This sales order has several tax codes: name the one the change request is taxed at',
    );
  }
  return rows[0]!;
}

/** The order's money columns after moving its taxable base by `base` and its tax by `tax` (both signed). */
export function movedTotals(order: OrderRow, base: Dec, tax: Dec) {
  const subtotal = new Dec(order.subtotal).plus(base);
  const taxable = new Dec(order.taxableAmount).plus(base);
  const taxAmount = new Dec(order.taxAmount).plus(tax);
  const total = taxable.plus(taxAmount);
  return { subtotal, taxable, taxAmount, total };
}

async function writeOrder(
  ctx: AmendContext,
  totals: ReturnType<typeof movedTotals>,
  newBase: Dec,
  newTax: Dec,
): Promise<void> {
  const { tx, scope, order, row, deps } = ctx;
  const now = deps.clock();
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
    updatedAt: now,
  });
}

async function increase(ctx: AmendContext, delta: Dec): Promise<StoredResult> {
  const { tx, scope, order, row, taxCode, lines, input } = ctx;
  const newBase = new Dec(row.base).plus(delta);
  const newTax = bucketVat(newBase, taxCode);
  const taxDelta = newTax.minus(row.tax);
  const inclusive = delta.plus(taxDelta);
  const totals = movedTotals(order, delta, taxDelta);

  const soLines = await tx
    .select({ lineNo: salesOrderLines.lineNo, uom: salesOrderLines.uom })
    .from(salesOrderLines)
    .where(scoped(scope).where(salesOrderLines, eq(salesOrderLines.salesOrderId, order.id)))
    .orderBy(asc(salesOrderLines.lineNo));
  const lineNo = soLines.reduce((max, l) => Math.max(max, l.lineNo), 0) + 1;
  const seq = lines.reduce((max, l) => Math.max(max, l.seq), 0) + 1;
  const own = {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    salesOrderId: order.id,
  };

  await writeOrder(ctx, totals, newBase, newTax);
  // 0911 freezes the lines of a confirmed order; the amendment is the one writer allowed to add one (P7 C27).
  await tx.execute(sql`SELECT set_config('bos.order_amendment', 'on', true)`);
  await tx.insert(salesOrderLines).values({
    ...own,
    lineNo,
    description: input.label,
    ...lumpLine(order.supplyType),
    uom: soLines[0]?.uom ?? 'lot',
    quantity: '1.0000',
    unitPrice: money(delta),
    taxCodeId: row.taxCodeId,
    gross: money(delta),
    discountAlloc: '0.00',
    taxable: money(delta),
  });
  // Off again at once: nothing else in this transaction may change the order's lines.
  await tx.execute(sql`SELECT set_config('bos.order_amendment', 'off', true)`);
  // A T&M order has no milestones to add to: the change request raises the time budget instead (P7 C23), and
  // a manual line would never lift the cap.
  const budget =
    order.billingMode === 'time_material'
      ? lines
          .filter((l) => l.trigger === 'time' && l.label === TIME_BUDGET_LABEL)
          .sort((a, b) => a.seq - b.seq)[0]
      : undefined;
  if (order.billingMode === 'time_material' && budget === undefined) {
    throw new Error(`T&M order ${order.id} has no time budget line`);
  }
  let scheduleLineSeq = seq;
  if (budget !== undefined) {
    scheduleLineSeq = budget.seq;
    const planned = budget.status === 'planned';
    // Allocate the change in the rounded order total, not an independently rounded top-up.
    const nextBudgetNpr = (planned ? new Dec(budget.amountNpr) : ZERO).plus(
      amendedNprDelta(order, totals.total),
    );
    if (nextBudgetNpr.lte(0))
      throw conflict(
        'schedule_line_not_planned',
        'The time budget cannot be represented at the order exchange rate',
      );
    await tx
      .update(billingScheduleLines)
      .set({
        ...(planned ? {} : { status: 'planned' as const }),
        amount: money(planned ? new Dec(budget.amount).plus(inclusive) : inclusive),
        amountNpr: money(nextBudgetNpr),
        version: budget.version + 1,
        updatedAt: ctx.deps.clock(),
      })
      .where(
        scoped(scope).where(
          billingScheduleLines,
          and(
            eq(billingScheduleLines.id, budget.id),
            eq(billingScheduleLines.version, budget.version),
          ),
        ),
      );
  } else {
    await tx.insert(billingScheduleLines).values({
      ...own,
      seq,
      label: input.label,
      trigger: 'manual',
      percent: null,
      amount: money(inclusive),
      amountNpr: money(nprOf(order, inclusive)),
      status: 'planned',
    });
  }
  const result: StoredResult = {
    mode: 'appended',
    salesOrderId: order.id,
    scheduleLineSeq,
    salesOrderLineNo: lineNo,
  };
  await audit(ctx, result, {
    totals,
    newBase,
    newTax,
    extra: { salesOrderLineNo: lineNo, scheduleLineSeq, amount: money(inclusive) },
  });
  return result;
}

/**
 * The descope when the order can absorb it; null when it cannot (the caller then asks for a credit note): planned
 * lines must cover the VAT-inclusive reduction, the bucket must stay at or above what live tax invoices already took
 * (or invoiceSlice would refuse the next slice), the discount must stay within the subtotal and the total above 0.
 */
async function reducePlannedLines(
  ctx: AmendContext,
  cut: Dec,
  lockedIds: ReadonlySet<string>,
): Promise<StoredResult | null> {
  const { tx, scope, order, row, taxCode, lines } = ctx;
  const newBase = new Dec(row.base).minus(cut);
  if (newBase.isNegative()) return null;
  const newTax = bucketVat(newBase, taxCode);
  const taxCut = new Dec(row.tax).minus(newTax);
  const reduction = cut.plus(taxCut);
  const totals = movedTotals(order, cut.negated(), taxCut.negated());
  // Only lines locked above and still planned after the lock are trimmed.
  const planned = lines.filter((l) => l.status === 'planned' && lockedIds.has(l.id));
  const plannedSum = planned.reduce((s, l) => s.plus(l.amount), ZERO);
  if (plannedSum.lt(reduction)) return null;
  if (totals.subtotal.lt(order.discountAmount) || totals.total.lte(0)) return null;
  const billed = await billedOnCode(tx, scope, order.id, ctx.taxPeriodIds);
  if (billed.base.gt(newBase) || billed.tax.gt(newTax)) return null;

  // The T&M budget is the only planned line; do not reprice the frozen NPR amounts of drafted/issued draw-downs.
  // If an exact split is impossible, refuse the reduction rather than storing a live line with zero NPR.
  const timeBudget =
    order.billingMode === 'time_material'
      ? planned.find((l) => l.trigger === 'time' && l.label === TIME_BUDGET_LABEL)
      : undefined;
  let nextBudgetNpr: Dec | undefined;
  if (order.billingMode === 'time_material') {
    if (!timeBudget || planned.length !== 1) return null;
    const nextBudget = new Dec(timeBudget.amount).minus(reduction);
    nextBudgetNpr = new Dec(timeBudget.amountNpr).plus(amendedNprDelta(order, totals.total));
    if (nextBudget.isZero() ? !nextBudgetNpr.isZero() : nextBudgetNpr.lte(0)) return null;
  }

  await writeOrder(ctx, totals, newBase, newTax);
  const touchedSeqs: number[] = [];
  const cancelledSeqs: number[] = [];
  let left = reduction;
  for (const line of [...planned].sort((a, b) => b.seq - a.seq)) {
    if (left.lte(0)) break;
    const amount = new Dec(line.amount);
    const take = Dec.min(amount, left);
    left = left.minus(take);
    const rest = amount.minus(take);
    const set = rest.isZero()
      ? { status: 'cancelled' as const }
      : {
          amount: money(rest),
          amountNpr: money(nextBudgetNpr ?? nprOf(order, rest)),
          percent: null,
        };
    const moved = await tx
      .update(billingScheduleLines)
      .set({ ...set, version: line.version + 1, updatedAt: ctx.deps.clock() })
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
    touchedSeqs.push(line.seq);
    if (rest.isZero()) cancelledSeqs.push(line.seq);
  }
  const result: StoredResult = {
    mode: 'reduced_planned_lines',
    salesOrderId: order.id,
    touchedSeqs,
  };
  await audit(ctx, result, {
    totals,
    newBase,
    newTax,
    extra: { touchedSeqs, cancelledSeqs, reduction: money(reduction) },
  });
  return result;
}

async function askForCreditNote(ctx: AmendContext): Promise<StoredResult> {
  const { order, input, deps, tx } = ctx;
  const result: StoredResult = { mode: 'credit_note_required', salesOrderId: order.id };
  await deps.audit.record(tx, {
    action: AUDIT_ACTION,
    entityType: AUDIT_ENTITY,
    entityId: order.id,
    before: null,
    after: null,
    meta: {
      changeRequestId: input.changeRequestId,
      mode: 'credit_note_required',
      priceDelta: input.priceDelta,
      priceDeltaNpr: input.priceDeltaNpr,
      descopeMode: input.descopeMode ?? 'reduce_planned_lines',
      requestHash: ctx.requestHash,
      result,
    },
  });
  if (deps.notify !== undefined) {
    await deps.notify.notifyRole(tx, 'finance', {
      title: `${order.number ?? 'A sales order'}: a change request needs a credit note`,
      body: `An approved change request takes ${input.priceDelta.replace('-', '')} ${order.currency} (before VAT) off ${order.number ?? 'this sales order'}, and its planned billing cannot absorb it. Issue a credit note for it.`,
      link: `/sales-orders/${order.id}`,
      dedupeKey: `sales_order.cr_credit_note:${input.changeRequestId}`,
    });
  }
  return result;
}

async function audit(
  ctx: AmendContext,
  result: StoredResult,
  change: {
    totals: ReturnType<typeof movedTotals>;
    newBase: Dec;
    newTax: Dec;
    extra: Record<string, unknown>;
  },
): Promise<void> {
  const { deps, tx, order, row, input } = ctx;
  await deps.audit.record(tx, {
    action: AUDIT_ACTION,
    entityType: AUDIT_ENTITY,
    entityId: order.id,
    before: {
      subtotal: order.subtotal,
      taxableAmount: order.taxableAmount,
      taxAmount: order.taxAmount,
      total: order.total,
      amountNpr: order.amountNpr,
      taxCodeId: row.taxCodeId,
      base: row.base,
      tax: row.tax,
      version: order.version,
    },
    after: {
      subtotal: money(change.totals.subtotal),
      taxableAmount: money(change.totals.taxable),
      taxAmount: money(change.totals.taxAmount),
      total: money(change.totals.total),
      taxCodeId: row.taxCodeId,
      base: money(change.newBase),
      tax: money(change.newTax),
      version: order.version + 1,
      ...change.extra,
    },
    meta: {
      changeRequestId: input.changeRequestId,
      mode: result.mode,
      priceDelta: input.priceDelta,
      priceDeltaNpr: input.priceDeltaNpr,
      requestHash: ctx.requestHash,
      result,
    },
  });
}

/** Delta between the old and new rounded order snapshots; the T&M budget absorbs this exact amount. */
function amendedNprDelta(order: OrderRow, newTotal: Dec): Dec {
  return amountNpr({ total: newTotal, currency: order.currency, fxRate: order.fxRate }).minus(
    order.amountNpr,
  );
}

/** A schedule line's NPR value at the order's rate (never below 0.01: the 0020 check wants it positive). */
function nprOf(order: OrderRow, amount: Dec): Dec {
  return Dec.max(toNpr(amount, order.currency, order.fxRate), new Dec('0.01'));
}

/** What the order's live (not discarded) tax invoices already took on one tax code, as draftFromSchedule reads it. */
export async function billedOnCode(
  tx: DbTransaction,
  scope: TxScope,
  orderId: string,
  taxPeriodIds: readonly string[],
): Promise<{ base: Dec; tax: Dec }> {
  const rows = await tx
    .select({ base: invoiceTaxSummary.base, tax: invoiceTaxSummary.tax })
    .from(invoiceTaxSummary)
    .innerJoin(
      invoices,
      and(
        eq(invoices.tenantId, invoiceTaxSummary.tenantId),
        eq(invoices.organizationId, invoiceTaxSummary.organizationId),
        eq(invoices.id, invoiceTaxSummary.invoiceId),
      ),
    )
    .where(
      and(
        eq(invoices.tenantId, scope.tenantId),
        eq(invoices.organizationId, scope.organizationId),
        eq(invoices.salesOrderId, orderId),
        eq(invoices.kind, 'tax_invoice'),
        ne(invoices.status, 'discarded'),
        // A full credit releases the schedule line and restores the unbilled budget.
        isNull(invoices.creditedInFullAt),
        inArray(invoiceTaxSummary.taxCodeId, taxPeriodIds),
      ),
    );
  return rows.reduce((s, r) => ({ base: s.base.plus(r.base), tax: s.tax.plus(r.tax) }), {
    base: ZERO,
    tax: ZERO,
  });
}
