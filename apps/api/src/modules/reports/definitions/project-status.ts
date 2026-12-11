import type { ReportColumn } from '@bos/contracts';
import { projects, PROJECT_STATUSES } from '@bos/db';
import { and, eq, sql } from 'drizzle-orm';
import { projectReadWhere } from '../../projects/projects-lifecycle.service';
import type { ReportDefinition } from '../report-definition';
const COLUMNS: readonly ReportColumn[] = [
  { key: 'status', label: 'Status', kind: 'text' },
  { key: 'count', label: 'Projects', kind: 'number' },
];
export const PROJECT_STATUS_REPORT_LABELS: Readonly<
  Record<(typeof PROJECT_STATUSES)[number], string>
> = {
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
  group: 'projects',
  permission: 'project.read',
  groupByValues: [],
  definition: 'Projects you can see, counted by their current status. Filters do not apply.',
  csvColumns: COLUMNS,
  async run(tx, principal) {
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
    found.sort((a, b) => PROJECT_STATUSES.indexOf(a.status) - PROJECT_STATUSES.indexOf(b.status));
    const rows = found.map((r) => ({
      status: PROJECT_STATUS_REPORT_LABELS[r.status],
      count: r.count,
    }));
    return {
      key: PROJECT_STATUS_REPORT.key,
      title: PROJECT_STATUS_REPORT.title,
      definition: PROJECT_STATUS_REPORT.definition,
      columns: [...COLUMNS],
      rows,
      rowCount: rows.length,
      series: [
        {
          key: 'count',
          label: 'Projects',
          currency: null,
          points: found.map((r) => ({
            x: PROJECT_STATUS_REPORT_LABELS[r.status],
            y: String(r.count),
            href: `/projects?status=${r.status}`,
          })),
        },
      ],
    };
  },
};
