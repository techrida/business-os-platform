// The quotations-expiring report: approved or sent quotations whose validity ends within a 7, 14 or 30 day window.
import {
  EXPIRY_WINDOWS,
  EXPIRY_WINDOW_DAYS,
  EXPIRY_WINDOW_LABELS,
  type ExpiryWindow,
  type ReportColumn,
} from '@bos/contracts';
import { quotations, rptQuotations } from '@bos/db';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';

import { scopeWhereFor } from '../../../platform/authz/authz.service';
import type { ReportDefinition } from '../report-definition';
import { QUOTATION_STATUS_REPORT_LABELS } from './quotations';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'number', label: 'Quotation', kind: 'text' },
  { key: 'status', label: 'Status', kind: 'text' },
  { key: 'validUntil', label: 'Valid until', kind: 'date' },
  { key: 'daysLeft', label: 'Days left', kind: 'number' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'total', label: 'Total', kind: 'money' },
];

export const QUOTATIONS_EXPIRING_REPORT: ReportDefinition = {
  key: 'quotations_expiring',
  title: 'Quotations expiring',
  group: 'commercial',
  permission: 'reports.commercial.read',
  groupByValues: EXPIRY_WINDOWS,
  definition:
    "Approved or sent quotations whose validity ends today or in the next 7, 14 or 30 days, counted from today in Kathmandu. Owner and Currency filter the list; From, To and Source do not apply. Totals are shown in each quotation's own currency and never added across currencies.",
  csvColumns: COLUMNS,
  async run(tx, principal, filters) {
    const window = (filters.groupBy ?? 'd30') as ExpiryWindow;
    const days = EXPIRY_WINDOW_DAYS[window];
    const v = rptQuotations;
    const found = await tx
      .select({
        quotationId: v.quotationId,
        number: v.number,
        status: v.status,
        validUntil: v.validUntil,
        daysToExpiry: v.daysToExpiry,
        currency: v.currency,
        total: v.total,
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
          inArray(v.status, ['approved', 'sent']),
          gte(v.daysToExpiry, 0),
          lte(v.daysToExpiry, 30),
          filters.owner === undefined ? undefined : eq(v.ownerUserId, filters.owner),
          filters.currency === undefined ? undefined : eq(v.currency, filters.currency),
        ),
      )
      .orderBy(asc(v.daysToExpiry), asc(v.number));

    // Counts over all fetched rows, so the chart always shows the three windows; amounts never cross currencies.
    const series = [
      {
        key: 'count',
        label: 'Quotations',
        currency: null,
        points: EXPIRY_WINDOWS.map((w) => ({
          x: EXPIRY_WINDOW_LABELS[w],
          y: String(found.filter((row) => row.daysToExpiry <= EXPIRY_WINDOW_DAYS[w]).length),
          href: null,
        })),
      },
    ];

    const rows = found
      .filter((row) => row.daysToExpiry <= days)
      .map((row) => ({
        number: row.number,
        status: QUOTATION_STATUS_REPORT_LABELS[row.status],
        validUntil: row.validUntil,
        daysLeft: row.daysToExpiry,
        currency: row.currency,
        total: row.total,
      }));

    return {
      key: QUOTATIONS_EXPIRING_REPORT.key,
      title: QUOTATIONS_EXPIRING_REPORT.title,
      definition: QUOTATIONS_EXPIRING_REPORT.definition,
      columns: [...COLUMNS],
      rows,
      series,
      rowCount: rows.length,
    };
  },
};
