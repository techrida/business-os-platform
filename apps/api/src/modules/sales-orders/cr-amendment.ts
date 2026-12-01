// Change-request amendment of a confirmed sales order (P5-U3 S2, lead decision option A: the CR amount is PRE-VAT,
// like quotation prices). The projects module calls it when a priced change request is approved; no HTTP route, so
// it runs in the caller's `tx` (no withTx) and never retries; a deadlock (40P01) is the caller's to retry with the
// whole transaction.
// Serves the NFRs:
// - "no double effects", per (order, change request) and whatever the actor: the order row is locked FIRST, then this
//   order's `sales_order.cr_amended` audit rows are searched for the change request id (audit.read_events, in the same
//   tx, so a row written earlier in this tx counts too). A match with the same request hash answers the stored result
//   (`replayed: true`); another body is 422. The order lock makes the check race-free: a second application waits on
//   it and then finds the first one's audit row. (withIdempotency is not used: its key includes the actor id.)
//   The caller opens its transaction with the default withTx (tenant audit-chain lock first): with `audit: 'lazy'`
//   this function takes the order row before the chain lock, the reverse of a default-mode writer;
// - "lock order": the sales order, then its CURRENT planned schedule lines, read after the order lock
//   (LedgerService.lockForMoneyCommand), as markBillable and InvoiceDraftingService.draftFromSchedule take them. Every
//   writer of an order's schedule lines holds the order lock, so no planned line appears or moves after the read;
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
import { and, asc, eq, ne, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import type { Actor, TxScope } from '../../platform/db/tx';
import { canonicalSha256 } from '../../platform/hashing/canonical-json';
import { loadTaxCodePeriods } from '../quotations/pricing/tax-codes.resolver';
import type { DeliveryBillingDeps } from './delivery-billing';

/** The audit action every application writes; its meta {changeRequestId, requestHash, result} is the replay record. */
export const CR_AMENDED_ACTION = 'sales_order.cr_amended';
const AUDIT_ACTION = CR_AMENDED_ACTION;
const AUDIT_ENTITY = 'sales_orders';
/** audit.read_events answers at most this many events per call. */
const AUDIT_PAGE = 500;

export type CrDescopeMode = 'reduce_planned_lines' | 'credit_note';

export interface ChangeRequestAmendmentInput {
  salesOrderId: string;
  /** The approved change request: the replay key (per order) and the audit meta. */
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
  return { ...input, label };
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
 * the named one is not the order's; 422 `change_request_reused` when the CR id was applied to this order with another
 * body. The order version is bumped when the order changed; every mode writes one `sales_order.cr_amended` audit row
 * with meta {changeRequestId, mode, requestHash, result}. A replay (same order and CR id, any actor) answers the
 * stored result with `replayed: true`, before the status check, so it still answers after the order closed.
 */
export async function applyChangeRequestAmendment(
  deps: CrAmendmentDeps,
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  raw: ChangeRequestAmendmentInput,
): Promise<ChangeRequestAmendmentResult> {
  const input = parseInput(raw);
  const requestHash = canonicalSha256(input).toString('hex');
  const locked = await deps.ledger.lockForMoneyCommand(tx, scope, [
    { rank: 'sales_order', ids: [input.salesOrderId], table: salesOrders },
  ]);
  if ((locked.sales_order ?? []).length === 0) throw notFound();
  const prior = await priorApplication(tx, scope, input.salesOrderId, input.changeRequestId);
  if (prior !== null) {
    if (prior.requestHash !== requestHash) {
      throw unprocessable(
        'change_request_reused',
        'This change request was already applied to this sales order with a different amount or label',
      );
    }
    return { ...prior.result, replayed: true };
  }
  return { ...(await amend(deps, tx, scope, actor, input, requestHash)), replayed: false };
}

/**
 * The earlier application of `changeRequestId` to this order, from the meta of its `sales_order.cr_amended` audit
 * row, or null. bos_app reads the audit trail only through audit.read_events (forward pages by id, filtered by
 * entity), so the pages are walked here and the action and change request matched in code, as
 * ProjectsLifecycleService.planRevisionOf does. The caller holds the order lock, so no application can commit between
 * this read and its own write.
 */
async function priorApplication(
  tx: DbTransaction,
  scope: TxScope,
  orderId: string,
  changeRequestId: string,
): Promise<{ requestHash: string; result: StoredResult } | null> {
  let cursor: string | null = null;
  for (;;) {
    const page: { rows: { id: string; action: string; meta: unknown }[] } = await tx.execute<{
      id: string;
      action: string;
      meta: unknown;
    }>(sql`SELECT id::text AS id, action, meta
             FROM audit.read_events(${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
                  ${AUDIT_ENTITY}::text, ${orderId}::text, NULL::timestamptz, NULL::timestamptz,
                  ${cursor}::bigint, ${AUDIT_PAGE}::integer)`);
    for (const event of page.rows) {
      if (event.action !== AUDIT_ACTION) continue;
      const meta = event.meta as {
        changeRequestId?: unknown;
        requestHash?: unknown;
        result?: StoredResult;
      } | null;
      if (
        meta?.changeRequestId === changeRequestId &&
        typeof meta.requestHash === 'string' &&
        meta.result !== undefined
      ) {
        return { requestHash: meta.requestHash, result: meta.result };
      }
    }
    const last = page.rows.at(-1);
    if (page.rows.length < AUDIT_PAGE || last === undefined) return null;
    cursor = last.id;
  }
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
  lines: LineRow[];
}

function pickTaxRow(rows: readonly TaxRow[], taxCodeId: string | undefined): TaxRow {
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
function movedTotals(order: OrderRow, base: Dec, tax: Dec) {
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
  if (moved.length === 0)
    throw new Error(`tax summary row ${row.id} vanished under the order lock`);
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
  await tx.insert(salesOrderLines).values({
    ...own,
    lineNo,
    description: input.label,
    uom: soLines[0]?.uom ?? 'lot',
    quantity: '1.0000',
    unitPrice: money(delta),
    taxCodeId: row.taxCodeId,
    gross: money(delta),
    discountAlloc: '0.00',
    taxable: money(delta),
  });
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
  const result: StoredResult = {
    mode: 'appended',
    salesOrderId: order.id,
    scheduleLineSeq: seq,
    salesOrderLineNo: lineNo,
  };
  await audit(ctx, result, {
    totals,
    newBase,
    newTax,
    extra: { salesOrderLineNo: lineNo, scheduleLineSeq: seq, amount: money(inclusive) },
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
  const billed = await billedOnCode(tx, scope, order.id, row.taxCodeId);
  if (billed.base.gt(newBase) || billed.tax.gt(newTax)) return null;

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
      : { amount: money(rest), amountNpr: money(nprOf(order, rest)), percent: null };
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
  const result: StoredResult = { mode: 'reduced_planned_lines', salesOrderId: order.id, touchedSeqs };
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

/** A schedule line's NPR value at the order's rate (never below 0.01: the 0020 check wants it positive). */
function nprOf(order: OrderRow, amount: Dec): Dec {
  return Dec.max(toNpr(amount, order.currency, order.fxRate), new Dec('0.01'));
}

/** What the order's live (not discarded) tax invoices already took on one tax code, as draftFromSchedule reads it. */
async function billedOnCode(
  tx: DbTransaction,
  scope: TxScope,
  orderId: string,
  taxCodeId: string,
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
        eq(invoiceTaxSummary.taxCodeId, taxCodeId),
      ),
    );
  return rows.reduce((s, r) => ({ base: s.base.plus(r.base), tax: s.tax.plus(r.tax) }), {
    base: ZERO,
    tax: ZERO,
  });
}
