// The draft sales order of an accepted quotation version (F1-Q25, Kuu 2026-11-20: "auto-create a draft for the
// Accountant to confirm"). Plain functions over the caller's transaction, so the quotation outcome (which runs in
// the portal's and the staff route's transactions) and SalesOrdersService.confirm build the draft the same way and
// neither module needs the other's providers.
//
// Planning reads only and refuses with a code (no NPR snapshot, a schedule that cannot be split, no customer);
// inserting writes the order, its lines, tax summary and schedule, every line `planned`: the advance becomes
// billable when the Accountant confirms the order, never on a draft. The draft has no number (the SO number is taken
// at confirm, sales_orders_number_status_check). One live order per quotation: the caller holds the quotation's row
// lock and checks first; sales_orders_one_live_per_quotation is the backstop.
import {
  billingScheduleLines,
  catalogItems,
  paymentTerms,
  quotationLines,
  type quotations,
  quotationTaxSummary,
  type quotationVersions,
  salesOrderLines,
  salesOrderRecurrences,
  salesOrders,
  salesOrderTaxSummary,
  scoped,
} from '@bos/db';
import { RecurrenceInputSchema, type RecurrenceInput } from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';

import { type AuditService } from '../../platform/audit/audit.service';
import { type DbTransaction } from '../../platform/db/db.module';
import { type TxScope } from '../../platform/db/tx';
import { type SettingsService } from '../../platform/settings/settings.service';
import {
  defaultScheduleFor,
  type PlannedScheduleLine,
  planSchedule,
  ScheduleRuleError,
  scheduleTemplateOf,
} from './rules';
import { generatePeriodLines, splitLastTakesRest } from './recurrence/recurrence-lines';
import { planTimeBudget } from './time-billing/time-budget';

type QuotationRow = typeof quotations.$inferSelect;
type VersionRow = typeof quotationVersions.$inferSelect;
type OrderRow = typeof salesOrders.$inferSelect;

/** Everything an order of `version` copies, read and checked before any write. */
export interface DraftPlan {
  customerPartyId: string;
  fxRate: string;
  amountNpr: string;
  creditDays: number;
  lines: (typeof quotationLines.$inferSelect)[];
  taxRows: (typeof quotationTaxSummary.$inferSelect)[];
  schedule: PlannedScheduleLine[];
  /** P7 C21: the recurrence of a recurring version (its box), else null. */
  recurrence: RecurrenceInput | null;
}

/** Why an accepted version cannot become an order as it stands; the codes the confirm route answers 422 with. */
export interface DraftRefusal {
  code:
    'invalid_payment_schedule' | 'no_npr_snapshot' | 'no_customer' | 'recurrence_total_mismatch';
  message: string;
}

export type DraftPlanResult = { ok: true; plan: DraftPlan } | { ok: false; refusal: DraftRefusal };

/** Reads and checks what an order of `version` needs. Throws only on a database error. */
export async function planDraftOrder(
  tx: DbTransaction,
  scope: TxScope,
  settings: SettingsService,
  quotation: QuotationRow,
  version: VersionRow,
): Promise<DraftPlanResult> {
  const customerPartyId = quotation.customerPartyId;
  if (customerPartyId === null) {
    return {
      ok: false,
      refusal: { code: 'no_customer', message: `Quotation ${quotation.number} has no customer` },
    };
  }
  const isNpr = version.currency === 'NPR';
  const fxRate = version.fxRate ?? (isNpr ? '1' : null);
  const amountNpr = version.amountNpr ?? (isNpr ? version.total : null);
  if (fxRate === null || amountNpr === null) {
    return {
      ok: false,
      refusal: {
        code: 'no_npr_snapshot',
        message: `Quotation ${quotation.number} has no NPR rate snapshot`,
      },
    };
  }
  const defaultSchedule = defaultScheduleFor(
    await settings.get(scope, 'sales.default_schedule_by_kind'),
    quotation.supplyType,
  );
  let schedule: PlannedScheduleLine[];
  let recurrence: RecurrenceInput | null = null;
  try {
    if (version.billingMode === 'recurring') {
      const rec = RecurrenceInputSchema.parse(version.recurrence);
      if (!new Dec(rec.periodAmount).times(rec.termPeriods).eq(version.taxableAmount)) {
        return {
          ok: false,
          refusal: {
            code: 'recurrence_total_mismatch',
            message: 'The billing periods do not add up to the quotation total.',
          },
        };
      }
      const periods = generatePeriodLines(rec);
      const amounts = splitLastTakesRest(version.total, periods.length);
      const npr = splitLastTakesRest(amountNpr, periods.length);
      recurrence = rec;
      schedule = periods.map((p, i) => ({
        seq: p.seq,
        label: p.label,
        trigger: 'date' as const,
        percent: new Dec(amounts[i]!).div(version.total).times(100).toDecimalPlaces(4).toFixed(4),
        amount: amounts[i]!,
        amountNpr: npr[i]!,
        status: 'planned' as const,
        plannedDate: p.plannedDate,
      }));
    } else if (version.billingMode === 'time_material') {
      schedule = planTimeBudget(version.total, amountNpr);
    } else {
      schedule = planSchedule(
        scheduleTemplateOf(version.paymentSchedule, defaultSchedule),
        version.total,
        amountNpr,
      );
    }
  } catch (error) {
    if (error instanceof ScheduleRuleError) {
      return { ok: false, refusal: { code: 'invalid_payment_schedule', message: error.message } };
    }
    throw error;
  }
  const [lines, taxRows, creditDays] = await Promise.all([
    tx
      .select()
      .from(quotationLines)
      .where(scoped(scope).where(quotationLines, eq(quotationLines.versionId, version.id)))
      .orderBy(asc(quotationLines.lineNo)),
    tx
      .select()
      .from(quotationTaxSummary)
      .where(
        scoped(scope).where(quotationTaxSummary, eq(quotationTaxSummary.versionId, version.id)),
      ),
    creditDaysOf(tx, scope, version.paymentTermId),
  ]);
  return {
    ok: true,
    plan: { customerPartyId, fxRate, amountNpr, creditDays, lines, taxRows, schedule, recurrence },
  };
}

/** Writes the draft order of `plan`; returns its id. Every schedule line starts `planned`. */
export async function insertDraftOrder(
  tx: DbTransaction,
  scope: TxScope,
  quotation: QuotationRow,
  version: VersionRow,
  plan: DraftPlan,
  createdBy: string | null,
): Promise<string> {
  const [created] = await tx
    .insert(salesOrders)
    .values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      supplyType: quotation.supplyType,
      customerPartyId: plan.customerPartyId,
      quotationId: quotation.id,
      quotationVersionId: version.id,
      status: 'draft',
      currency: version.currency as OrderRow['currency'],
      subtotal: version.subtotal,
      discountAmount: version.discountAmount,
      taxableAmount: version.taxableAmount,
      taxAmount: version.taxAmount,
      total: version.total,
      fxRate: plan.fxRate,
      fxSource: version.fxSource,
      fxDate: version.fxDate,
      amountNpr: plan.amountNpr,
      calcVersion: version.calcVersion,
      creditDays: plan.creditDays,
      billingMode: version.billingMode,
      createdBy,
    })
    .returning({ id: salesOrders.id });
  const orderId = created!.id;
  const own = {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    salesOrderId: orderId,
  };
  // quotation_lines.catalog_item_id has had no foreign key (0016); an id that names no catalogue item is not copied, so
  // the order line's key (0910) cannot refuse the confirm.
  const itemIds = [
    ...new Set(plan.lines.map((l) => l.catalogItemId).filter((id): id is string => id !== null)),
  ];
  const known =
    itemIds.length > 0
      ? new Set(
          (
            await tx
              .select({ id: catalogItems.id })
              .from(catalogItems)
              .where(
                and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, itemIds)),
              )
          ).map((r) => r.id),
        )
      : new Set<string>();
  if (plan.lines.length > 0) {
    await tx.insert(salesOrderLines).values(
      plan.lines.map((l) => ({
        ...own,
        lineNo: l.lineNo,
        catalogItemId:
          l.catalogItemId !== null && known.has(l.catalogItemId) ? l.catalogItemId : null,
        description: l.description,
        supplyKind: l.supplyKind,
        hsCode: l.hsCode,
        hsDescription: l.hsDescription,
        uom: l.uom,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        taxCodeId: l.taxCodeId,
        gross: l.gross,
        discountAlloc: l.discountAlloc,
        taxable: l.taxable,
      })),
    );
  }
  if (plan.taxRows.length > 0) {
    await tx.insert(salesOrderTaxSummary).values(
      plan.taxRows.map((t) => ({
        ...own,
        taxCodeId: t.taxCodeId,
        label: t.label,
        rate: t.rate,
        base: t.base,
        tax: t.tax,
      })),
    );
  }
  await tx.insert(billingScheduleLines).values(
    plan.schedule.map((l) => ({
      ...own,
      seq: l.seq,
      label: l.label,
      trigger: l.trigger,
      percent: l.percent,
      amount: l.amount,
      amountNpr: l.amountNpr,
      plannedDate: l.plannedDate ?? null,
      status: 'planned' as const,
    })),
  );
  if (plan.recurrence !== null) {
    await tx.insert(salesOrderRecurrences).values({
      ...own,
      frequency: plan.recurrence.frequency,
      calendar: plan.recurrence.calendar,
      billTiming: plan.recurrence.billTiming,
      periodAmount: plan.recurrence.periodAmount,
      termPeriods: plan.recurrence.termPeriods,
      firstPeriodStart: plan.recurrence.firstPeriodStart,
      renewalMode: plan.recurrence.renewalMode,
      renewalNoticeDays: plan.recurrence.renewalNoticeDays,
    });
  }
  return orderId;
}

/** The quotation's live (not cancelled) order, if any. The caller holds the quotation's row lock. */
export async function liveOrderOf(
  tx: DbTransaction,
  scope: TxScope,
  quotationId: string,
): Promise<Pick<OrderRow, 'id' | 'status' | 'quotationVersionId'> | undefined> {
  const [live] = await tx
    .select({
      id: salesOrders.id,
      status: salesOrders.status,
      quotationVersionId: salesOrders.quotationVersionId,
    })
    .from(salesOrders)
    .where(
      scoped(scope).where(
        salesOrders,
        and(eq(salesOrders.quotationId, quotationId), ne(salesOrders.status, 'cancelled')),
      ),
    );
  return live;
}

export type AutoDraftResult =
  | { drafted: true; orderId: string }
  | { drafted: false; reason: 'exists'; orderId: string }
  | { drafted: false; reason: 'refused'; refusal: DraftRefusal };

/**
 * F1-Q25: drafts the order of a version that was just accepted, inside the acceptance's transaction (the caller
 * holds the quotation's row lock). An order that already exists is left alone. A version that cannot become an
 * order is not drafted: the acceptance stands, the refusal is audited on the quotation and returned, so the caller
 * can tell the owner; the manual confirm route then answers the same 422 until the cause is fixed. A database error
 * is not caught: it rolls the acceptance back, and the caller's Idempotency-Key makes the retry safe.
 */
export async function draftOrderOnAcceptance(
  tx: DbTransaction,
  scope: TxScope,
  deps: { settings: SettingsService; audit: AuditService },
  quotation: QuotationRow,
  version: VersionRow,
  createdBy: string | null,
): Promise<AutoDraftResult> {
  const live = await liveOrderOf(tx, scope, quotation.id);
  if (live !== undefined) return { drafted: false, reason: 'exists', orderId: live.id };
  const planned = await planDraftOrder(tx, scope, deps.settings, quotation, version);
  if (!planned.ok) {
    await deps.audit.record(tx, {
      action: 'sales_order.draft_refused',
      entityType: 'quotations',
      entityId: quotation.id,
      before: null,
      after: { versionId: version.id, code: planned.refusal.code, reason: planned.refusal.message },
    });
    return { drafted: false, reason: 'refused', refusal: planned.refusal };
  }
  const orderId = await insertDraftOrder(tx, scope, quotation, version, planned.plan, createdBy);
  await deps.audit.record(tx, {
    action: 'sales_order.drafted',
    entityType: 'sales_orders',
    entityId: orderId,
    before: null,
    after: {
      quotationId: quotation.id,
      quotationVersionId: version.id,
      total: version.total,
      schedule: planned.plan.schedule.map((l) => ({
        label: l.label,
        trigger: l.trigger,
        amount: l.amount,
      })),
    },
  });
  return { drafted: true, orderId };
}

async function creditDaysOf(
  tx: DbTransaction,
  scope: TxScope,
  paymentTermId: string | null,
): Promise<number> {
  if (paymentTermId === null) return 0;
  const [term] = await tx
    .select({ netDays: paymentTerms.netDays })
    .from(paymentTerms)
    .where(and(eq(paymentTerms.tenantId, scope.tenantId), eq(paymentTerms.id, paymentTermId)));
  return term?.netDays ?? 0;
}
