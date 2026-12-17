import type { ReportColumn } from '@bos/contracts';
import { invoices } from '@bos/db';
import { and, eq, gte, lte, inArray, sql, type SQL } from 'drizzle-orm';
import type { Principal } from '../../../platform/authz/principal';
import { kathmanduDay } from '../../receivables/receivables.rules';
import { monthsBack, seriesByCurrency } from '../reports.rules';
import type { ReportDefinition } from '../report-definition';
const COLUMNS: readonly ReportColumn[] = [
  { key: 'month', label: 'Month', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Documents', kind: 'number' },
  { key: 'amount', label: 'Amount', kind: 'money' },
];
function billingReach(
  principal: Principal,
  permission: 'invoice.read' | 'payment.read',
): SQL | undefined {
  return principal.grants.get(permission) === 'all' ? undefined : sql`false`;
}
export const INVOICED_REVENUE_REPORT: ReportDefinition = {
  key: 'invoiced_revenue',
  title: 'Invoiced revenue',
  group: 'billing',
  permission: 'invoice.read',
  groupByValues: [],
  definition:
    'Issued tax invoices and debit notes less credit notes, by the month of their issue date, in each currency. Totals include tax. From and To filter on the issue date (the last 12 months when empty); Currency filters the list; Owner and Source do not apply.',
  csvColumns: COLUMNS,
  async run(tx, principal, filters) {
    const today = kathmanduDay(new Date());
    const month = sql<string>`to_char(${invoices.issueDate}, 'YYYY-MM')`;
    const rows = await tx
      .select({
        month,
        currency: invoices.currency,
        count: sql<number>`count(*)::int`,
        amount: sql<string>`coalesce(sum(case when ${invoices.kind} = 'credit_note' then -${invoices.total} else ${invoices.total} end), 0)::numeric(18,2)::text`,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.tenantId, principal.tenantId),
          eq(invoices.organizationId, principal.organizationId),
          billingReach(principal, 'invoice.read'),
          eq(invoices.status, 'issued'),
          inArray(invoices.kind, ['tax_invoice', 'credit_note', 'debit_note']),
          gte(invoices.issueDate, filters.from ?? monthsBack(today, 11)),
          lte(invoices.issueDate, filters.to ?? today),
          filters.currency === undefined ? undefined : eq(invoices.currency, filters.currency),
        ),
      )
      .groupBy(month, invoices.currency)
      .orderBy(month, invoices.currency);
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
