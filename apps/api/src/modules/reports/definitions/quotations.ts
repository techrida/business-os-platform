// The quotations report: quotations by the status of their current version, counted or valued per currency, over
// rpt_quotations.
import type { ReportColumn } from '@bos/contracts';

import type { ReportDefinition } from '../report-definition';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'group', label: 'Status', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Quotations', kind: 'number' },
  { key: 'total', label: 'Value', kind: 'money' },
];

export const QUOTATIONS_REPORT: ReportDefinition = {
  key: 'quotations',
  title: 'Quotations',
  definition:
    'Quotations by the status of their current version. By status counts them; By value adds up their totals in each currency. From and To filter on the issue date. Source does not apply.',
  group: 'commercial',
  permission: 'reports.commercial.read',
  groupByValues: ['status', 'value'],
  csvColumns: COLUMNS,
  run() {
    throw new Error('not implemented');
  },
};
