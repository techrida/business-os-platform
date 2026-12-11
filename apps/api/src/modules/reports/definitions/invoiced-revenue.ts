// The invoiced revenue report (US-133, unit C05): issued tax invoices and debit notes less credit notes, by month.
import type { ReportColumn } from '@bos/contracts';

import type { ReportDefinition } from '../report-definition';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'month', label: 'Month', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Documents', kind: 'number' },
  { key: 'amount', label: 'Amount', kind: 'money' },
];

export const INVOICED_REVENUE_REPORT: ReportDefinition = {
  key: 'invoiced_revenue',
  title: 'Invoiced revenue',
  definition:
    'Issued tax invoices and debit notes less credit notes, by the month of their issue date, in each currency. Totals include tax. From and To filter on the issue date (the last 12 months when empty); Currency filters the list; Owner and Source do not apply.',
  group: 'billing',
  permission: 'invoice.read',
  groupByValues: [],
  csvColumns: COLUMNS,
  async run() {
    throw new Error('not implemented');
  },
};
