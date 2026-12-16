import type { ReportFilters } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import { can } from '../../../platform/authz/can';
import type { ReportDefinition } from '../../reports/report-definition';
import { readInventoryReport } from './inventory-report.queries';
import {
  INVENTORY_REPORTS,
  assertExportSize,
  toReportColumns,
  visibleColumns,
} from './inventory-report.rules';

export const INVENTORY_REPORT_ENTRIES: readonly ReportDefinition[] = INVENTORY_REPORTS.map(
  (meta) => ({
    key: meta.key,
    title: meta.title,
    definition: meta.definition,
    group: 'inventory',
    permission: 'inventory.report.read',
    groupByValues: [],
    csvColumns: toReportColumns(visibleColumns(meta, true)),
    async run(tx, principal, filters: ReportFilters) {
      const scope = { tenantId: principal.tenantId, organizationId: principal.organizationId };
      const today = kathmanduDateString(new Date());
      const result = await readInventoryReport(
        tx,
        scope,
        meta.name,
        { from: filters.from, to: filters.to },
        null,
        today,
      );
      assertExportSize(result.total);
      const columns = visibleColumns(meta, can(principal, 'inventory.cost.read').allowed);
      return {
        key: meta.key,
        title: meta.title,
        definition: meta.definition,
        columns: toReportColumns(columns),
        rows: result.rows.map((row) =>
          Object.fromEntries(columns.map((column) => [column.key, row[column.key] ?? null])),
        ),
        series: [],
        rowCount: result.rows.length,
      };
    },
  }),
);
