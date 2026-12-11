// The six executive tiles of the Reports page (US-132, unit C05), in their ledger order (names/commercial/ui.md 5.3).
import type { ReportTile } from './report-tile';

export const OPEN_PIPELINE_TILE: ReportTile = {
  key: 'open_pipeline',
  label: 'Open pipeline',
  reportKey: 'pipeline',
  order: 10,
  async value() {
    throw new Error('not implemented');
  },
};

export const INVOICED_THIS_MONTH_TILE: ReportTile = {
  key: 'invoiced_this_month',
  label: 'Invoiced this month',
  reportKey: 'invoiced_revenue',
  order: 20,
  async value() {
    throw new Error('not implemented');
  },
};

export const COLLECTED_THIS_MONTH_TILE: ReportTile = {
  key: 'collected_this_month',
  label: 'Collected this month',
  reportKey: 'collections',
  order: 30,
  async value() {
    throw new Error('not implemented');
  },
};

export const OVERDUE_RECEIVABLES_TILE: ReportTile = {
  key: 'overdue_receivables',
  label: 'Overdue receivables',
  reportKey: 'receivables_aging',
  order: 40,
  async value() {
    throw new Error('not implemented');
  },
};

export const APPROVALS_WAITING_TILE: ReportTile = {
  key: 'approvals_waiting',
  label: 'Approvals waiting',
  reportKey: 'approval_aging',
  order: 50,
  async value() {
    throw new Error('not implemented');
  },
};

export const ACTIVE_PROJECTS_TILE: ReportTile = {
  key: 'active_projects',
  label: 'Active projects',
  reportKey: 'project_status',
  order: 60,
  async value() {
    throw new Error('not implemented');
  },
};

export const EXECUTIVE_TILES: readonly ReportTile[] = [
  OPEN_PIPELINE_TILE,
  INVOICED_THIS_MONTH_TILE,
  COLLECTED_THIS_MONTH_TILE,
  OVERDUE_RECEIVABLES_TILE,
  APPROVALS_WAITING_TILE,
  ACTIVE_PROJECTS_TILE,
];
