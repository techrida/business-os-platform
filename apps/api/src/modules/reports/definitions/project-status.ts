import type { ReportColumn } from '@bos/contracts';
import type { ReportDefinition } from '../report-definition';
const COLUMNS: readonly ReportColumn[] = [{ key: 'status', label: 'Status', kind: 'text' }, { key: 'count', label: 'Projects', kind: 'number' }];
export const PROJECT_STATUS_REPORT: ReportDefinition = {
 key: 'project_status', title: 'Project status', group: 'projects', permission: 'project.read', groupByValues: [],
 definition: 'Projects you can see, counted by their current status. Filters do not apply.', csvColumns: COLUMNS,
 async run() { throw new Error('not implemented'); },
};
