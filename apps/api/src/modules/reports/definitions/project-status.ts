// The project status report (US-133, unit C05): the projects the caller can see, counted by their current status.
import type { ProjectStatus, ReportColumn } from '@bos/contracts';

import type { ReportDefinition } from '../report-definition';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'status', label: 'Status', kind: 'text' },
  { key: 'count', label: 'Projects', kind: 'number' },
];

export const PROJECT_STATUS_REPORT_LABELS: Readonly<Record<ProjectStatus, string>> = {
  draft: 'Draft',
  planned: 'Planned',
  active: 'Active',
  on_hold: 'On Hold',
  awaiting_customer: 'Awaiting Customer',
  uat: 'UAT',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export const PROJECT_STATUS_REPORT: ReportDefinition = {
  key: 'project_status',
  title: 'Project status',
  definition: 'Projects you can see, counted by their current status. Filters do not apply.',
  group: 'projects',
  permission: 'project.read',
  groupByValues: [],
  csvColumns: COLUMNS,
  async run() {
    throw new Error('not implemented');
  },
};
