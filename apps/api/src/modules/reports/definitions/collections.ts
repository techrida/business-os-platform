import type { ReportColumn } from '@bos/contracts';
import type { ReportDefinition } from '../report-definition';
const COLUMNS: readonly ReportColumn[] = [{ key: 'month', label: 'Month', kind: 'text' }, { key: 'currency', label: 'Currency', kind: 'text' }, { key: 'count', label: 'Payments', kind: 'number' }, { key: 'amount', label: 'Amount', kind: 'money' }];
export const COLLECTIONS_REPORT: ReportDefinition = {
 key: 'collections', title: 'Collections', group: 'billing', permission: 'payment.read', groupByValues: [],
 definition: 'Verified customer payments by the month they were received, in each currency. From and To filter on the received date (the last 12 months when empty); Currency filters the list; Owner and Source do not apply.', csvColumns: COLUMNS,
 async run() { throw new Error('not implemented'); },
};
