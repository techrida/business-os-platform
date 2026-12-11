// The project status report (US-133, unit C05): the projects the caller can see, counted by their current status.
import type { ProjectStatus, ReportColumn, ReportResult } from '@bos/contracts';
import { PROJECT_STATUSES, projects } from '@bos/db';
import { and, eq, sql } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import { projectReadWhere } from '../../projects/projects-lifecycle.service';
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
  async run(tx: DbTransaction, principal: Principal): Promise<ReportResult> {
    const found = await tx
      .select({ status: projects.status, count: sql<number>`count(*)::int` })
      .from(projects)
      .where(
        and(
          eq(projects.tenantId, principal.tenantId),
          eq(projects.organizationId, principal.organizationId),
          projectReadWhere(principal, {
            tenantId: principal.tenantId,
            organizationId: principal.organizationId,
          }),
        ),
      )
      .groupBy(projects.status);
    const byStatus = new Map(found.map((row) => [row.status, row.count]));
    const rows = PROJECT_STATUSES.flatMap((status) => {
      const count = byStatus.get(status);
      return count === undefined
        ? []
        : [{ status: PROJECT_STATUS_REPORT_LABELS[status], count }];
    });
    const points = PROJECT_STATUSES.flatMap((status) => {
      const count = byStatus.get(status);
      return count === undefined
        ? []
        : [
            {
              x: PROJECT_STATUS_REPORT_LABELS[status],
              y: String(count),
              href: `/projects?status=${status}`,
            },
          ];
    });
    return {
      key: PROJECT_STATUS_REPORT.key,
      title: PROJECT_STATUS_REPORT.title,
      definition: PROJECT_STATUS_REPORT.definition,
      columns: [...COLUMNS],
      rows,
      series: [{ key: 'count', label: 'Projects', currency: null, points }],
      rowCount: rows.length,
    };
  },
};
