// BillableTimeService (P7 C22): for the project of a T&M order, every approved, billable timesheet entry up to a date,
// grouped by person and the rate each would bill at (resolveBillingRate), plus the entries that cannot be billed and
// the order's time budget. Read-only. No cost figure leaves the query: of the entry's cost columns only
// cost_currency (the rate card's currency) is read, for the currency rule, and it is never returned (AC-5). Runs in
// withTx because project_billing_rates has the tenant RLS rule. Entries linked on a live invoice (invoice_time_entries,
// C23) are billed and left out.
import {
  type BillableTimeDto,
  type BillableTimeGroup,
  BillableTimeQuerySchema,
} from '@bos/contracts';
import {
  billingScheduleLines,
  invoiceTimeEntries,
  projectBillingRates,
  projects,
  salesOrders,
  scoped,
  timesheetEntries,
} from '@bos/db';
import { Dec } from '@bos/locale';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { resolveTaxCode } from '@bos/money-rules';
import { and, asc, eq, inArray, isNull, lte, notExists, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../platform/db/db.module';
import { parseOr400 } from '../../approvals/approvals.controller';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { personNames } from '../../../platform/users/person-names';
import { bucketVat } from '../cr-amendment';
import { INVOICE_CLOCK, kathmanduDay } from '../../invoices/invoice-support';
import { loadOrderTax } from './order-tax';
import { SalesOrdersCaller } from '../sales-orders.caller';
import { lineAmount, resolveBillingRate } from './rate-resolution';
import { timeBudgetOf } from './time-budget';
import { notATimeMaterialOrder, notFound } from './time-billing.errors';

interface GroupTotals {
  group: BillableTimeGroup;
  hours: Dec;
  amount: Dec;
}

@Injectable()
export class BillableTimeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: SalesOrdersCaller,
    @Optional() @Inject(INVOICE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** 404 outside the entity, before the query is checked (400); 409 `not_a_time_material_order` when the project has no order or a non-T&M one. */
  read(projectId: string, rawQuery: unknown): Promise<BillableTimeDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [project] = await tx
          .select({ id: projects.id, salesOrderId: projects.salesOrderId })
          .from(projects)
          .where(scoped(scope).where(projects, eq(projects.id, projectId)));
        if (project === undefined) throw notFound('Project');
        // Parsed after the scoped lookup: another entity's id is 404 whatever the query says.
        const query = parseOr400(BillableTimeQuerySchema, rawQuery);
        if (project.salesOrderId === null) throw notATimeMaterialOrder();
        const [order] = await tx
          .select()
          .from(salesOrders)
          .where(scoped(scope).where(salesOrders, eq(salesOrders.id, project.salesOrderId)));
        if (order === undefined || order.billingMode !== 'time_material') {
          throw notATimeMaterialOrder();
        }

        // The draft covers the whole order, not just its entry project. Keep the requested project id for
        // context, but read all its sibling projects and use each entry's own project's rate.
        const orderProjects = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(scoped(scope).where(projects, eq(projects.salesOrderId, order.id)));
        const projectIds = orderProjects.map((p) => p.id);
        const [entries, rates, schedule] = await Promise.all([
          tx
            .select({
              id: timesheetEntries.id,
              userId: timesheetEntries.userId,
              projectId: timesheetEntries.projectId,
              workDate: timesheetEntries.workDate,
              hours: timesheetEntries.hours,
              description: timesheetEntries.description,
              costCurrency: timesheetEntries.costCurrency,
              frozenBillableRate: timesheetEntries.frozenBillableRate,
            })
            .from(timesheetEntries)
            .where(
              scoped(scope).where(
                timesheetEntries,
                and(
                  inArray(timesheetEntries.projectId, projectIds),
                  eq(timesheetEntries.status, 'approved'),
                  eq(timesheetEntries.billable, true),
                  lte(timesheetEntries.workDate, query.to),
                  // P7 C23: an entry on a live invoice is billed; a released one is free again.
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
            .orderBy(asc(timesheetEntries.workDate), asc(timesheetEntries.id)),
          tx
            .select()
            .from(projectBillingRates)
            .where(
              scoped(scope).where(
                projectBillingRates,
                inArray(projectBillingRates.projectId, projectIds),
              ),
            ),
          tx
            .select({
              trigger: billingScheduleLines.trigger,
              status: billingScheduleLines.status,
              amount: billingScheduleLines.amount,
            })
            .from(billingScheduleLines)
            .where(
              scoped(scope).where(
                billingScheduleLines,
                eq(billingScheduleLines.salesOrderId, order.id),
              ),
            ),
        ]);

        const names = new Map(
          (
            await personNames(
              tx,
              scope.tenantId,
              entries.map((e) => e.userId),
            )
          ).map((n) => [n.userId, n.name]),
        );
        const projectRates = rates.map((r) => ({
          projectId: r.projectId,
          userId: r.userId,
          currency: r.currency,
          hourlyRate: r.hourlyRate,
          effectiveFrom: r.effectiveFrom,
          effectiveTo: r.effectiveTo,
          roleLabel: r.roleLabel,
        }));

        const groups = new Map<string, GroupTotals>();
        const cannotBill: BillableTimeDto['cannotBill'] = [];
        for (const e of entries) {
          const personName = names.get(e.userId) ?? 'Unnamed user';
          const resolved = resolveBillingRate({
            orderCurrency: order.currency,
            workDate: e.workDate,
            userId: e.userId,
            projectRates: projectRates.filter((r) => r.projectId === e.projectId),
            frozenBillableRate: e.frozenBillableRate,
            frozenRateCurrency: e.costCurrency,
          });
          if ('cannotBill' in resolved) {
            cannotBill.push({
              entryId: e.id,
              personName,
              workDate: e.workDate,
              hours: e.hours,
              reason: resolved.cannotBill,
            });
            continue;
          }
          const key = `${e.userId}|${resolved.rate}|${resolved.source}|${resolved.roleLabel ?? ''}`;
          const totals = groups.get(key) ?? {
            group: {
              userId: e.userId,
              personName,
              roleLabel: resolved.roleLabel,
              rate: resolved.rate,
              rateSource: resolved.source,
              hours: '0.00',
              amount: '0.00',
              entries: [],
            },
            hours: new Dec(0),
            amount: new Dec(0),
          };
          totals.group.entries.push({
            id: e.id,
            workDate: e.workDate,
            hours: e.hours,
            description: e.description,
          });
          totals.hours = totals.hours.plus(e.hours);
          totals.amount = totals.amount.plus(lineAmount(e.hours, resolved.rate));
          groups.set(key, totals);
        }

        const sorted = [...groups.values()]
          .map(({ group, hours, amount }) => ({
            ...group,
            hours: hours.toFixed(2),
            amount: amount.toFixed(2),
          }))
          .sort(
            (a, b) =>
              a.personName.localeCompare(b.personName) || new Dec(a.rate).cmp(new Dec(b.rate)),
          );
        const total = sorted.reduce((sum, g) => sum.plus(g.amount), new Dec(0));
        // The order's VAT on the total, so the dialog can compare it with the VAT-inclusive budget. Absent when the
        // order has several tax codes (drafting refuses those with 422 anyway).
        const taxCode = await loadOrderTax(tx, scope, order.id)
          .then(({ code, periods }) => resolveTaxCode(periods, code, kathmanduDay(this.clock())))
          .catch(() => undefined);
        const totalWithTax =
          taxCode === undefined ? undefined : total.plus(bucketVat(total, taxCode)).toFixed(2);
        return {
          projectId,
          salesOrderId: order.id,
          currency: order.currency,
          to: query.to,
          groups: sorted,
          cannotBill,
          budget: timeBudgetOf(schedule),
          total: total.toFixed(2),
          ...(totalWithTax === undefined || taxCode === undefined
            ? {}
            : { totalWithTax, tax: { kind: taxCode.kind, rateBp: taxCode.rateBp } }),
        };
      },
      READ_ONLY,
    );
  }
}
