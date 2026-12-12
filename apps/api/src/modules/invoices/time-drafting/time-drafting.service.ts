// TimeDraftingService (P7 C23): one draft tax invoice from the approved, unbilled hours of a T&M order.
// Serves the NFRs:
// - "no double effects": the order is locked first (sales order, then schedule line, then the invoice: the P3 lock
//   order), so two drafts of one order take turns; invoice_time_entries_one_live_idx is the backstop, and a 23505 on
//   it answers 409 `time_entry_already_billed`;
// - "amounts are exact": a line is the sum of each entry's round(hours * rate, 2), quantity 1; the invoice total is
//   priced by priceInvoice; the budget line (a VAT-inclusive slice of the order total) gives that total to a new
//   draw-down line in the same transaction, so the schedule sum check holds;
// - "no cost leaves": no cost column is read, stored, audited or printed.
import { type DraftFromTimeResult, type DraftInvoiceFromTimeBody } from '@bos/contracts';
import {
  billingScheduleLines,
  invoiceLines,
  invoices,
  invoiceTimeEntries,
  projectBillingRates,
  projects,
  salesOrders,
  scoped,
  timesheetEntries,
} from '@bos/db';
import { Dec } from '@bos/locale';
import { amountNpr } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lte, max, notExists, notInArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { withIdempotency } from '../../../platform/db/idempotency';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { personNames } from '../../../platform/users/person-names';
import { lumpLine } from '../../sales-classification/classification';
import { LedgerService } from '../../ledger/ledger.service';
import { lineAmount, resolveBillingRate } from '../../sales-orders/time-billing/rate-resolution';
import { loadOrderTax } from '../../sales-orders/time-billing/order-tax';
import { TIME_BUDGET_LABEL } from '../../sales-orders/time-billing/time-budget';
import { InvoiceDraftingService, rangeAs400 } from '../invoice-drafting.service';
import { priceInvoice } from '../invoice-pricing';
import {
  assertStaff,
  conflict,
  INVOICE_CLOCK,
  InvoiceCaller,
  kathmanduDay,
  pgError,
} from '../invoice-support';

const AUDIT_ENTITY = 'invoices';
const ONE_LIVE_INDEX = 'invoice_time_entries_one_live_idx';

type ScheduleLine = typeof billingScheduleLines.$inferSelect;
type ReleaseReason = 'draft_discarded' | 'full_credit_note';

interface Group {
  userId: string;
  roleLabel: string | null;
  rate: string;
  source: 'project_rate' | 'rate_card';
  hours: Dec;
  amount: Dec;
  entries: { id: string; hours: string }[];
}

export const orderNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Sales order not found' });
export const notTimeMaterial = () =>
  new ConflictException({
    code: 'not_a_time_material_order',
    message: 'This order is not billed by time.',
  });
export const noBillableTime = () =>
  new ConflictException({
    code: 'no_billable_time',
    message: 'There is no time to bill for this period.',
  });
export const budgetExceeded = (shortBy: string, currency: string) =>
  new ConflictException({
    code: 'time_budget_exceeded',
    message: 'This would go over the time budget of the order.',
    details: { shortBy, currency },
  });
export const alreadyBilled = () =>
  new ConflictException({
    code: 'time_entry_already_billed',
    message: 'Some of this time is already on an invoice.',
  });
export const badBody = (message: string) =>
  new BadRequestException({ code: 'bad_request', message });

@Injectable()
export class TimeDraftingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly caller: InvoiceCaller,
    private readonly ledger: LedgerService,
    // The explicit forwardRef supplies the token without a circular class read in constructor metadata.
    @Inject(forwardRef(() => InvoiceDraftingService))
    private readonly drafting: Pick<InvoiceDraftingService, 'insertDraftInTx'>,
    @Optional() @Inject(INVOICE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The route: one draft tax invoice from approved time; in its own withTx + withIdempotency. */
  async fromTime(
    body: DraftInvoiceFromTimeBody,
    idempotencyKey: string,
  ): Promise<DraftFromTimeResult> {
    const { scope, actor, principal } = this.caller.current();
    assertStaff(principal);
    this.authz.assert('invoice.draft', { ...scope, ownerUserId: principal.userId });
    try {
      const done = await withTx(this.db, scope, actor, (tx) =>
        withIdempotency(
          tx,
          { command: 'invoice.from_time', key: idempotencyKey, body },
          async () => ({
            status: 201,
            response: await this.draftFromTime(tx, scope, actor, body),
          }),
        ),
      );
      return done.response;
    } catch (error) {
      const pg = pgError(error);
      if (pg?.code === '23505' && pg.constraint === ONE_LIVE_INDEX) throw alreadyBilled();
      throw error;
    }
  }

  async draftFromTime(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    body: DraftInvoiceFromTimeBody,
  ): Promise<{ invoiceId: string }> {
    const now = this.clock();
    // 1. The order, locked first.
    await this.ledger.lockForMoneyCommand(tx, scope, [
      { rank: 'sales_order', ids: [body.salesOrderId], table: salesOrders },
    ]);
    const [order] = await tx
      .select()
      .from(salesOrders)
      .where(scoped(scope).where(salesOrders, eq(salesOrders.id, body.salesOrderId)))
      .limit(1);
    if (order === undefined) throw orderNotFound();
    if (order.billingMode !== 'time_material') throw notTimeMaterial();
    if (order.status !== 'confirmed') throw conflict(`The sales order is ${order.status}`);
    if (order.customerPartyId === null) throw new Error(`sales order ${order.id} has no customer`);

    // 2. The budget line, locked.
    const lines = await tx
      .select()
      .from(billingScheduleLines)
      .where(
        scoped(scope).where(billingScheduleLines, eq(billingScheduleLines.salesOrderId, order.id)),
      )
      .orderBy(asc(billingScheduleLines.seq));
    const budget = lines.find((l) => l.trigger === 'time' && l.label === TIME_BUDGET_LABEL);
    if (budget === undefined) throw new Error(`T&M order ${order.id} has no time budget line`);
    await this.ledger.lockForMoneyCommand(tx, scope, [
      { rank: 'schedule_line', ids: [budget.id], table: billingScheduleLines },
    ]);
    // Read again under the lock: the order lock already serialises writers, this is the line as it is now.
    const [fresh] = await tx
      .select()
      .from(billingScheduleLines)
      .where(scoped(scope).where(billingScheduleLines, eq(billingScheduleLines.id, budget.id)));
    const live = fresh ?? budget;
    const budgetLeft = live.status === 'planned' ? new Dec(live.amount) : new Dec(0);

    // 3. The projects of the order.
    const orderProjects = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(scoped(scope).where(projects, eq(projects.salesOrderId, order.id)));
    if (orderProjects.length === 0) throw noBillableTime();
    const projectIds = orderProjects.map((p) => p.id);

    // 4. The approved, unbilled entries and the projects' rates.
    const entries = await tx
      .select({
        id: timesheetEntries.id,
        userId: timesheetEntries.userId,
        workDate: timesheetEntries.workDate,
        hours: timesheetEntries.hours,
        costCurrency: timesheetEntries.costCurrency,
        frozenBillableRate: timesheetEntries.frozenBillableRate,
        projectId: timesheetEntries.projectId,
      })
      .from(timesheetEntries)
      .where(
        scoped(scope).where(
          timesheetEntries,
          and(
            eq(timesheetEntries.status, 'approved'),
            eq(timesheetEntries.billable, true),
            lte(timesheetEntries.workDate, body.periodEnd),
            inArray(timesheetEntries.projectId, projectIds),
            body.excludedEntryIds.length === 0
              ? undefined
              : notInArray(timesheetEntries.id, body.excludedEntryIds),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(invoiceTimeEntries)
                .where(
                  and(
                    eq(invoiceTimeEntries.tenantId, timesheetEntries.tenantId),
                    eq(invoiceTimeEntries.organizationId, timesheetEntries.organizationId),
                    eq(invoiceTimeEntries.timesheetEntryId, timesheetEntries.id),
                    isNull(invoiceTimeEntries.releasedAt),
                  ),
                ),
            ),
          ),
        ),
      )
      .orderBy(asc(timesheetEntries.workDate), asc(timesheetEntries.id));
    const rateRows = await tx
      .select()
      .from(projectBillingRates)
      .where(
        scoped(scope).where(
          projectBillingRates,
          inArray(projectBillingRates.projectId, projectIds),
        ),
      );

    // 5. The rate of each entry, grouped by person and rate.
    const groups = new Map<string, Group>();
    for (const e of entries) {
      const resolved = resolveBillingRate({
        orderCurrency: order.currency,
        workDate: e.workDate,
        userId: e.userId,
        projectRates: rateRows
          .filter((r) => r.projectId === e.projectId)
          .map((r) => ({
            userId: r.userId,
            currency: r.currency,
            hourlyRate: r.hourlyRate,
            effectiveFrom: r.effectiveFrom,
            effectiveTo: r.effectiveTo,
            roleLabel: r.roleLabel,
          })),
        frozenBillableRate: e.frozenBillableRate,
        frozenRateCurrency: e.costCurrency,
      });
      if ('cannotBill' in resolved) continue;
      const key = `${e.userId}|${resolved.rate}|${resolved.source}|${resolved.roleLabel ?? ''}`;
      const g = groups.get(key) ?? {
        userId: e.userId,
        roleLabel: resolved.roleLabel,
        rate: resolved.rate,
        source: resolved.source,
        hours: new Dec(0),
        amount: new Dec(0),
        entries: [],
      };
      g.entries.push({ id: e.id, hours: e.hours });
      g.hours = g.hours.plus(e.hours);
      g.amount = g.amount.plus(lineAmount(e.hours, resolved.rate));
      groups.set(key, g);
    }
    if (groups.size === 0) throw noBillableTime();
    const ordered = [...groups.values()];

    // 6. Names, for the line text.
    const names = new Map(
      (
        await personNames(
          tx,
          scope.tenantId,
          ordered.map((g) => g.userId),
        )
      ).map((n) => [n.userId, n.name]),
    );

    // 7. Tax: the order's single code.
    const { taxCodeId, periods } = await loadOrderTax(tx, scope, order.id);

    // 8. Price: one line per group, quantity 1 at the group's summed amount.
    const priced = rangeAs400(() =>
      priceInvoice(
        {
          currency: order.currency,
          asOf: kathmanduDay(now),
          lines: ordered.map((g) => ({
            description: lineText(names.get(g.userId) ?? 'Unnamed user', g, body.periodEnd),
            uom: 'lot',
            quantity: '1.0000',
            unitPrice: g.amount.toFixed(2),
            taxCodeId,
          })),
          discount: null,
        },
        periods,
      ),
    );

    // 9. The budget.
    const total = new Dec(priced.columns.total);
    if (total.lte(0)) throw noBillableTime();
    if (total.gt(budgetLeft)) {
      throw budgetExceeded(total.minus(budgetLeft).toFixed(2), order.currency);
    }

    // 10-11. The invoice and its line ids.
    const invoiceId = await this.drafting.insertDraftInTx(
      tx,
      scope,
      actor,
      { ...priced, lines: priced.lines.map((l) => ({ ...l, ...lumpLine(order.supplyType) })) },
      {
        supplyType: order.supplyType,
        kind: 'tax_invoice',
        customerPartyId: order.customerPartyId,
        salesOrderId: order.id,
        scheduleLineId: null,
        manualReason: null,
        dueDate: null,
        currency: order.currency,
      },
    );
    const lineIds = await tx
      .select({ id: invoiceLines.id, lineNo: invoiceLines.lineNo })
      .from(invoiceLines)
      .where(scoped(scope).where(invoiceLines, eq(invoiceLines.invoiceId, invoiceId)))
      .orderBy(asc(invoiceLines.lineNo));

    // 12. The links.
    await tx.insert(invoiceTimeEntries).values(
      ordered.flatMap((g, i) =>
        g.entries.map((entry) => ({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          invoiceId,
          invoiceLineId: lineIds[i]!.id,
          timesheetEntryId: entry.id,
          personName: names.get(g.userId) ?? 'Unnamed user',
          hours: entry.hours,
          rate: g.rate,
          rateSource: g.source,
          amount: lineAmount(entry.hours, g.rate),
        })),
      ),
    );

    // 13-14. The budget line gives the invoice total to a draw-down line.
    const takesAll = live.status === 'planned' && total.eq(live.amount);
    // Allocate the rounded remainder, not a rounded independent conversion on each draw. A prior release
    // or amendment can leave a rounding paisa in the live budget, so cap the split to its actual balance.
    const liveNpr = new Dec(live.amountNpr);
    const remaining = budgetLeft.minus(total);
    if (!takesAll && liveNpr.lt('0.02')) {
      throw conflict('The time budget cannot be split at the order exchange rate.');
    }
    const remainingNpr = takesAll
      ? new Dec(0)
      : Dec.min(
          liveNpr.minus('0.01'),
          Dec.max(
            '0.01',
            amountNpr({ total: remaining, currency: order.currency, fxRate: order.fxRate }),
          ),
        );
    const totalNpr = liveNpr.minus(remainingNpr);
    const own = billingScheduleLines;
    const moved = await tx
      .update(billingScheduleLines)
      .set(
        takesAll
          ? { status: 'cancelled' as const, version: live.version + 1, updatedAt: now }
          : {
              amount: remaining.toFixed(2),
              amountNpr: remainingNpr.toFixed(2),
              version: live.version + 1,
              updatedAt: now,
            },
      )
      .where(
        scoped(scope).where(
          own,
          and(eq(own.id, live.id), eq(own.status, 'planned'), eq(own.version, live.version)),
        ),
      )
      .returning({ id: own.id });
    if (moved.length === 0) throw conflict('The time budget was changed by someone else');

    // 15. The draw-down line.
    const [seqRow] = await tx
      .select({ top: max(billingScheduleLines.seq) })
      .from(billingScheduleLines)
      .where(
        scoped(scope).where(billingScheduleLines, eq(billingScheduleLines.salesOrderId, order.id)),
      );
    const [drawDown] = await tx
      .insert(billingScheduleLines)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        salesOrderId: order.id,
        seq: (seqRow?.top ?? 0) + 1,
        label: `Time to ${body.periodEnd}`,
        trigger: 'time',
        percent: null,
        amount: total.toFixed(2),
        amountNpr: totalNpr.toFixed(2),
        status: 'drafted',
        invoiceId,
      })
      .returning({ id: billingScheduleLines.id });

    // 16. The invoice names its draw-down line, so issue marks it invoiced.
    await tx
      .update(invoices)
      .set({
        scheduleLineId: drawDown!.id,
        version: sql`${invoices.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(
        scoped(scope).where(
          invoices,
          and(eq(invoices.id, invoiceId), eq(invoices.status, 'draft')),
        ),
      );

    // 17. Audit: no rate, no cost.
    await this.audit.record(tx, {
      action: 'invoice.time_drafted',
      entityType: AUDIT_ENTITY,
      entityId: invoiceId,
      meta: {
        salesOrderId: order.id,
        periodEnd: body.periodEnd,
        entries: ordered.reduce((n, g) => n + g.entries.length, 0),
        hours: ordered.reduce((h, g) => h.plus(g.hours), new Dec(0)).toFixed(2),
        total: total.toFixed(2),
      },
    });
    return { invoiceId };
  }

  /**
   * Releases the invoice's unreleased links, cancels its draw-down line and gives the amount back to the budget. 0
   * when the invoice bills no time. The caller holds the order lock.
   */
  async releaseTimeEntries(
    tx: DbTransaction,
    scope: TxScope,
    invoiceId: string,
    reason: ReleaseReason,
  ): Promise<number> {
    const now = this.clock();
    const released = await tx
      .update(invoiceTimeEntries)
      .set({ releasedAt: now, releaseReason: reason, updatedAt: now })
      .where(
        scoped(scope).where(
          invoiceTimeEntries,
          and(eq(invoiceTimeEntries.invoiceId, invoiceId), isNull(invoiceTimeEntries.releasedAt)),
        ),
      )
      .returning({ id: invoiceTimeEntries.id });
    if (released.length === 0) return 0;

    const [invoice] = await tx
      .select({ scheduleLineId: invoices.scheduleLineId, salesOrderId: invoices.salesOrderId })
      .from(invoices)
      .where(scoped(scope).where(invoices, eq(invoices.id, invoiceId)));
    const drawDown = await this.lineOf(tx, scope, invoice?.scheduleLineId ?? null);
    if (drawDown === undefined || drawDown.trigger !== 'time') {
      throw new Error(`T&M invoice ${invoiceId} has no draw-down line`);
    }
    const amount = new Dec(drawDown.amount);
    const amountNprBack = new Dec(drawDown.amountNpr);
    const cancelled = await tx
      .update(billingScheduleLines)
      .set({
        status: 'cancelled',
        invoiceId: null,
        version: sql`${billingScheduleLines.version} + 1`,
        updatedAt: now,
      })
      .where(
        scoped(scope).where(
          billingScheduleLines,
          and(
            eq(billingScheduleLines.id, drawDown.id),
            inArray(billingScheduleLines.status, ['drafted', 'invoiced']),
          ),
        ),
      )
      .returning({ id: billingScheduleLines.id });
    if (cancelled.length === 0) throw conflict('The draw-down line of this invoice is not live');

    const orderLines = await tx
      .select()
      .from(billingScheduleLines)
      .where(
        scoped(scope).where(
          billingScheduleLines,
          eq(billingScheduleLines.salesOrderId, drawDown.salesOrderId),
        ),
      )
      .orderBy(asc(billingScheduleLines.seq));
    const budget = orderLines.find((l) => l.trigger === 'time' && l.label === TIME_BUDGET_LABEL);
    if (budget === undefined)
      throw new Error(`T&M order ${drawDown.salesOrderId} has no time budget line`);
    await tx
      .update(billingScheduleLines)
      .set(
        budget.status === 'planned'
          ? {
              amount: new Dec(budget.amount).plus(amount).toFixed(2),
              amountNpr: new Dec(budget.amountNpr).plus(amountNprBack).toFixed(2),
              version: budget.version + 1,
              updatedAt: now,
            }
          : {
              status: 'planned' as const,
              amount: amount.toFixed(2),
              amountNpr: amountNprBack.toFixed(2),
              version: budget.version + 1,
              updatedAt: now,
            },
      )
      .where(
        scoped(scope).where(
          billingScheduleLines,
          and(
            eq(billingScheduleLines.id, budget.id),
            eq(billingScheduleLines.version, budget.version),
          ),
        ),
      );
    await this.audit.record(tx, {
      action: 'invoice.time_released',
      entityType: AUDIT_ENTITY,
      entityId: invoiceId,
      meta: { reason, entries: released.length, amount: amount.toFixed(2) },
    });
    return released.length;
  }

  private async lineOf(
    tx: DbTransaction,
    scope: TxScope,
    id: string | null,
  ): Promise<ScheduleLine | undefined> {
    if (id === null) return undefined;
    const [line] = await tx
      .select()
      .from(billingScheduleLines)
      .where(scoped(scope).where(billingScheduleLines, eq(billingScheduleLines.id, id)));
    return line;
  }
}

/** The line text: who, how long, at what rate, to when. The rate keeps its decimals when it has more than 2. */
function lineText(personName: string, g: Group, periodEnd: string): string {
  const rate = new Dec(g.rate);
  const printed = rate.decimalPlaces() <= 2 ? rate.toFixed(2) : g.rate;
  const role = g.roleLabel === null ? '' : ` (${g.roleLabel})`;
  return `${personName}${role}: ${g.hours.toFixed(2)} h at ${printed} per hour, to ${periodEnd}`;
}
