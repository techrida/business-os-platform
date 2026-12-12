// The nine Purchasing reports of Commercial's catalogue (P7 unit S12). Each reads every row its report holds, up
// to the export cap, inside the read-only transaction ReportsService.get already opened; the entity's own page
// (/procurement/reports/<name>) reads one page through ProcurementReportsService instead.
import type { ReportDefinition } from '../../reports/report-definition';
import { readProcurementReport } from './procurement-report.queries';
import {
  assertExportSize,
  PROCUREMENT_REPORTS,
  toReportColumns,
} from './procurement-report.rules';

export const PROCUREMENT_REPORT_ENTRIES: readonly ReportDefinition[] = PROCUREMENT_REPORTS.map(
  (meta): ReportDefinition => ({
    key: meta.key,
    title: meta.title,
    definition: meta.definition,
    group: 'purchasing',
    permission: 'procurement.report.read',
    groupByValues: [],
    csvColumns: toReportColumns(meta.columns),
    async run(tx, principal, filters) {
      const scope = { tenantId: principal.tenantId, organizationId: principal.organizationId };
      const read = await readProcurementReport(
        tx,
        scope,
        meta.name,
        { from: filters.from, to: filters.to },
        null,
      );
      assertExportSize(read.total);
      const rows = read.rows.map((row) =>
        Object.fromEntries(meta.columns.map((column) => [column.key, row[column.key] ?? null])),
      );
      return {
        key: meta.key,
        title: meta.title,
        definition: meta.definition,
        columns: toReportColumns(meta.columns),
        rows,
        series: [],
        rowCount: rows.length,
      };
    },
  }),
);
