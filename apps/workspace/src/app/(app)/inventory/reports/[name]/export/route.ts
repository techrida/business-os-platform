import { InventoryReportExportQuerySchema } from '@bos/contracts';

import { exportInventoryReportCsv } from '@/lib/api-inventory-reports';
import { createSupplyReportExportHandler } from '@/lib/supply-report-export';

import { reportPageOf } from '../../_lib/model';

export const dynamic = 'force-dynamic';

export const GET = createSupplyReportExportHandler({
  permission: 'inventory.report.read',
  deniedMessage: 'Your roles do not include inventory reports.',
  resolveReport: reportPageOf,
  singleParams: ['asOf', 'from', 'to', 'itemId', 'withinDays'],
  multiParams: ['warehouseId', 'categoryId'],
  parseQuery: (raw) => InventoryReportExportQuerySchema.safeParse(raw),
  exportCsv: exportInventoryReportCsv,
});
