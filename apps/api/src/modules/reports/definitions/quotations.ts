// The quotations report: quotations by the status of their current version, counted or valued per currency, over
// rpt_quotations.
import {
  QUOTATION_STATUSES,
  type QuotationStatus,
  type ReportColumn,
  type ReportSeries,
} from '@bos/contracts';
import { quotations, rptQuotations } from '@bos/db';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../../platform/authz/authz.service';
import type { ReportDefinition } from '../report-definition';
import { seriesByCurrency } from '../reports.rules';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'group', label: 'Status', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Quotations', kind: 'number' },
  { key: 'total', label: 'Value', kind: 'money' },
];

/** The status words of the quotation pages (workspace `components/p2/quotations/status.ts`). */
export const QUOTATION_STATUS_REPORT_LABELS: Record<QuotationStatus, string> = {
  draft: 'Draft',
  submitted: 'Awaiting approval',
  returned: 'Returned',
  approved: 'Approved',
  sent: 'Sent',
  accepted: 'Accepted',
  rejected: 'Rejected',
  expired: 'Expired',
  cancelled: 'Cancelled',
  superseded: 'Superseded',
};

export const QUOTATIONS_REPORT: ReportDefinition = {
  key: 'quotations',
  title: 'Quotations',
  definition:
    'Quotations by the status of their current version. By status counts them; By value adds up their totals in each currency. From and To filter on the issue date. Source does not apply.',
  group: 'commercial',
  permission: 'reports.commercial.read',
  groupByValues: ['status', 'value'],
  csvColumns: COLUMNS,
  async run(tx, principal, filters) {
    const by = filters.groupBy ?? 'status';
    const v = rptQuotations;
    const found = await tx
      .select({
        status: v.status,
        currency: v.currency,
        count: sql<number>`count(*)::int`,
        total: sql<string>`coalesce(sum(${v.total}), 0)::numeric(18,2)::text`,
      })
      .from(v)
      .where(
        and(
          inArray(
            v.quotationId,
            tx
              .select({ id: quotations.id })
              .from(quotations)
              .where(scopeWhereFor(principal, quotations, 'reports.commercial.read')),
          ),
          eq(v.tenantId, principal.tenantId),
          eq(v.organizationId, principal.organizationId),
          filters.from === undefined ? undefined : gte(v.issueDate, filters.from),
          filters.to === undefined ? undefined : lte(v.issueDate, filters.to),
          filters.owner === undefined ? undefined : eq(v.ownerUserId, filters.owner),
          filters.currency === undefined ? undefined : eq(v.currency, filters.currency),
        ),
      )
      .groupBy(v.status, v.currency);
    const ordered = found.sort(
      (a, b) =>
        QUOTATION_STATUSES.indexOf(a.status) - QUOTATION_STATUSES.indexOf(b.status) ||
        a.currency.localeCompare(b.currency),
    );
    const href = (status: string) => `/quotations?status=${status}`;
    const rows = ordered.map((r) => ({
      group: QUOTATION_STATUS_REPORT_LABELS[r.status],
      currency: r.currency,
      count: r.count,
      total: r.total,
    }));

    let series: ReportSeries[];
    if (by === 'value') {
      series = seriesByCurrency(
        ordered,
        (r) => QUOTATION_STATUS_REPORT_LABELS[r.status],
        (r) => r.total,
        (r) => href(r.status),
      );
    } else {
      // Counts of one status may be added across currencies; amounts never are.
      const counts = new Map<QuotationStatus, number>();
      for (const r of ordered) counts.set(r.status, (counts.get(r.status) ?? 0) + r.count);
      series = [
        {
          key: 'count',
          label: 'Quotations',
          currency: null,
          points: [...counts].map(([status, n]) => ({
            x: QUOTATION_STATUS_REPORT_LABELS[status],
            y: String(n),
            href: href(status),
          })),
        },
      ];
    }
    return {
      key: QUOTATIONS_REPORT.key,
      title: QUOTATIONS_REPORT.title,
      definition: QUOTATIONS_REPORT.definition,
      columns: [...COLUMNS],
      rows,
      series,
      rowCount: rows.length,
    };
  },
};
