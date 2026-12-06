// The pipeline report: open deals by stage or by owner, counted and valued per currency, over rpt_pipeline.
import type { ReportColumn } from '@bos/contracts';

import type { ReportDefinition } from '../report-definition';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'group', label: 'Stage', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Deals', kind: 'number' },
  { key: 'value', label: 'Value', kind: 'money' },
];

export const PIPELINE_REPORT: ReportDefinition = {
  key: 'pipeline',
  title: 'Pipeline',
  definition:
    'Open deals (every stage except Won and Lost) by stage or by owner, with their count and value in each currency. From and To filter on the expected close month; Source is the source of the lead the deal came from.',
  group: 'commercial',
  permission: 'reports.commercial.read',
  groupByValues: ['stage', 'owner'],
  csvColumns: COLUMNS,
  run() {
    throw new Error('not implemented');
  },
};
