import { ProcurementReportExportQuerySchema } from '@bos/contracts';

import { exportProcurementReportCsv } from '@/lib/api-procurement-reports';
import { createSupplyReportExportHandler } from '@/lib/supply-report-export';

import { reportPageOf } from '../../_lib/model';

export const dynamic = 'force-dynamic';

export const GET = createSupplyReportExportHandler({
  permission: 'procurement.report.read',
  deniedMessage: 'Your roles do not include procurement reports.',
  resolveReport: reportPageOf,
  singleParams: ['from', 'to', 'vendorId', 'projectId'],
  multiParams: ['status'],
  parseQuery: (raw) => ProcurementReportExportQuerySchema.safeParse(raw),
  exportCsv: exportProcurementReportCsv,
});
