import type { InventoryReportName, StoreDeskView } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { ReportFilter, ReportPage, ReportRead } from './inventory-report.rules';

export function readInventoryReport(
  _tx: DbTransaction,
  _scope: TxScope,
  _name: InventoryReportName,
  _filter: ReportFilter,
  _page: ReportPage | null,
  _today: string,
): Promise<ReportRead> {
  throw new Error('not implemented');
}

export function readStoreDeskCounts(
  _tx: DbTransaction,
  _scope: TxScope,
  _today: string,
): Promise<Omit<StoreDeskView, 'deliveriesHeld'> & { reservedSalesOrders: { salesOrderId: string; orders: number }[] }> {
  throw new Error('not implemented');
}
