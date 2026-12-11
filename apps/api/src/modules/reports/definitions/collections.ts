// The collections report (US-133, unit C05): verified customer payments, by the month they were received.
import type { ReportColumn, ReportResult } from '@bos/contracts';
import { payments } from '@bos/db';
import { and, asc, eq, gte, lte, sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import { kathmanduDay } from '../../receivables/receivables.rules';
import type { ReportDefinition } from '../report-definition';
import { monthsBack, seriesByCurrency } from '../reports.rules';

function billingReach(
  principal: Principal,
  permission: 'invoice.read' | 'payment.read',
): SQL | undefined {
  return principal.grants.get(permission) === 'all' ? undefined : sql`false`;
}

const COLUMNS: readonly ReportColumn[] = [
  { key: 'month', label: 'Month', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Payments', kind: 'number' },
  { key: 'amount', label: 'Amount', kind: 'money' },
];

export const COLLECTIONS_REPORT: ReportDefinition = {
  key: 'collections',
  title: 'Collections',
  definition:
    'Verified customer payments by the month they were received, in each currency. From and To filter on the received date (the last 12 months when empty); Currency filters the list; Owner and Source do not apply.',
  group: 'billing',
  permission: 'payment.read',
  groupByValues: [],
  csvColumns: COLUMNS,
  async run(tx: DbTransaction, principal: Principal, filters): Promise<ReportResult> {
    const today = kathmanduDay(new Date());
    const from = filters.from ?? monthsBack(today, 11);
    const to = filters.to ?? today;
    const month = sql<string>`to_char(${payments.receivedOn}, 'YYYY-MM')`;
    const amount = sql<string>`coalesce(sum(${payments.amount}), 0)::numeric(18,2)::text`;
    const rows = await tx
      .select({
        month,
        currency: payments.currency,
        count: sql<number>`count(*)::int`,
        amount,
      })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, principal.tenantId),
          eq(payments.organizationId, principal.organizationId),
          billingReach(principal, 'payment.read'),
          eq(payments.status, 'verified'),
          gte(payments.receivedOn, from),
          lte(payments.receivedOn, to),
          filters.currency === undefined
            ? undefined
            : eq(payments.currency, filters.currency),
        ),
      )
      .groupBy(month, payments.currency)
      .orderBy(month, asc(payments.currency));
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
