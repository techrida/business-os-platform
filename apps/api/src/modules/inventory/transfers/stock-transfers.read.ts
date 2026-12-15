import type {
  ListStockTransfersQuery,
  StockTransferListItem,
  StockTransferView,
} from '@bos/contracts';
import type { DbTransaction } from '../../../platform/db/tx';
import type { TxScope } from '../../../platform/db/tx';

export async function loadStockTransferView(
  _tx: DbTransaction,
  _scope: TxScope,
  _id: string,
  _opts: { mayMove: boolean },
): Promise<StockTransferView> {
  throw new Error('not implemented');
}

export async function listStockTransfers(
  _tx: DbTransaction,
  _scope: TxScope,
  _query: ListStockTransfersQuery,
): Promise<{ rows: StockTransferListItem[]; total: number }> {
  throw new Error('not implemented');
}
