// The invoiced revenue report (US-133, unit C05): issued tax invoices and debit notes less credit notes, by month.
import type { ReportColumn, ReportResult } from '@bos/contracts';
import { invoices } from '@bos/db';
import { and, asc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import { kathmanduDay } from '../../receivables/receivables.rules';
import type { ReportDefinition } from '../report-definition';
import { monthsBack, seriesByCurrency } from '../reports.rules';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'month', label: 'Month', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Documents', kind: 'number' },
  { key: 'amount', label: 'Amount', kind: 'money' },
];

/** Invoices and payments have no owner or department column: only an `all` grant may read them. */
function billingReach(
  principal: Principal,
  permission: 'invoice.read' | 'payment.read',
): SQL | undefined {
  return principal.grants.get(permission) === 'all' ? undefined : sql`false`;
}

export const INVOICED_REVENUE_REPORT: ReportDefinition = {
  key: 'invoiced_revenue',
  title: 'Invoiced revenue',
  definition:
    'Issued tax invoices and debit notes less credit notes, by the month of their issue date, in each currency. Totals include tax. From and To filter on the issue date (the last 12 months when empty); Currency filters the list; Owner and Source do not apply.',
  group: 'billing',
  permission: 'invoice.read',
  groupByValues: [],
  csvColumns: COLUMNS,
  async run(
    tx: DbTransaction,
    principal: Principal,
    filters,
  ): Promise<ReportResult> {
    const today = kathmanduDay(new Date());
    const from = filters.from ?? monthsBack(today, 11);
    const to = filters.to ?? today;
    const month = sql<string>`to_char(${invoices.issueDate}, 'YYYY-MM')`;
    const amount = sql<string>`coalesce(sum(case when ${invoices.kind} = 'credit_note' then -${invoices.total} else ${invoices.total} end), 0)::numeric(18,2)::text`;
    const rows = await tx
      .select({
        month,
        currency: invoices.currency,
        count: sql<number>`count(*)::int`,
        amount,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.tenantId, principal.tenantId),
          eq(invoices.organizationId, principal.organizationId),
          billingReach(principal, 'invoice.read'),
          eq(invoices.status, 'issued'),
          inArray(invoices.kind, ['tax_invoice', 'credit_note', 'debit_note']),
          gte(invoices.issueDate, from),
          lte(invoices.issueDate, to),
          filters.currency === undefined
            ? undefined
            : eq(invoices.currency, filters.currency),
        ),
      )
      .groupBy(month, invoices.currency)
      .orderBy(month, asc(invoices.currency));
    return {
      key: INVOICED_REVENUE_REPORT.key,
      title: INVOICED_REVENUE_REPORT.title,
      definition: INVOICED_REVENUE_REPORT.definition,
      columns: [...COLUMNS],
      rows,
      series: seriesByCurrency(
        rows,
        (r) => r.month,
        (r) => r.amount,
        () => null,
      ),
      rowCount: rows.length,
    };
  },
};
