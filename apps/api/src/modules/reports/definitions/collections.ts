import type { ReportColumn } from '@bos/contracts';
import { payments } from '@bos/db';
import { and, eq, gte, lte, sql, type SQL } from 'drizzle-orm';
import type { Principal } from '../../../platform/authz/principal';
import { kathmanduDay } from '../../receivables/receivables.rules';
import { monthsBack, seriesByCurrency } from '../reports.rules';
import type { ReportDefinition } from '../report-definition';
const COLUMNS: readonly ReportColumn[] = [
  { key: 'month', label: 'Month', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Payments', kind: 'number' },
  { key: 'amount', label: 'Amount', kind: 'money' },
];
function billingReach(
  principal: Principal,
  permission: 'invoice.read' | 'payment.read',
): SQL | undefined {
  return principal.grants.get(permission) === 'all' ? undefined : sql`false`;
}
export const COLLECTIONS_REPORT: ReportDefinition = {
  key: 'collections',
  title: 'Collections',
  group: 'billing',
  permission: 'payment.read',
  groupByValues: [],
  definition:
    'Verified customer payments by the month they were received, in each currency. From and To filter on the received date (the last 12 months when empty); Currency filters the list; Owner and Source do not apply.',
  csvColumns: COLUMNS,
  async run(tx, principal, filters) {
    const today = kathmanduDay(new Date());
    const month = sql<string>`to_char(${payments.receivedOn}, 'YYYY-MM')`;
    const rows = await tx
      .select({
        month,
        currency: payments.currency,
        count: sql<number>`count(*)::int`,
        amount: sql<string>`coalesce(sum(${payments.amount}), 0)::numeric(18,2)::text`,
      })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, principal.tenantId),
          eq(payments.organizationId, principal.organizationId),
          billingReach(principal, 'payment.read'),
          eq(payments.status, 'verified'),
          gte(payments.receivedOn, filters.from ?? monthsBack(today, 11)),
          lte(payments.receivedOn, filters.to ?? today),
          filters.currency === undefined ? undefined : eq(payments.currency, filters.currency),
        ),
      )
      .groupBy(month, payments.currency)
      .orderBy(month, payments.currency);
    return {
      key: COLLECTIONS_REPORT.key,
      title: COLLECTIONS_REPORT.title,
      definition: COLLECTIONS_REPORT.definition,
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
