import type { ProcFailure } from '../../../procurement/orders/_lib/failure-core';
import { inventoryFailure } from '@/components/supply/inventory-failure';

import { NO_MOVE_ACCESS } from './model';

export type TransferOp = 'load' | 'create' | 'dispatch' | 'receive' | 'cancel';

const API_WORDED: ReadonlySet<string> = new Set([
  'stock_insufficient',
  'serial_not_available',
  'serials_required',
  'batch_required',
  'stock_date_in_future',
  'item_not_stock',
  'item_retired',
  'unprocessable',
]);
const RELOAD_CODES: ReadonlySet<string> = new Set(['stock_insufficient', 'serial_not_available']);

const NOT_FOUND = 'This transfer was not found. It may belong to another company.';
const CONFLICT = 'This transfer changed since you opened it. Reload and try again.';

export function transferFailure(err: unknown, op: TransferOp): ProcFailure {
  return inventoryFailure(err, {
    apiWorded: API_WORDED,
    reloadCodes: RELOAD_CODES,
    words: () => ({
      notFound: NOT_FOUND,
      noPermission: NO_MOVE_ACCESS,
      conflict: (code) =>
        code === 'invalid_transition'
          ? {
              message:
                op === 'receive'
                  ? 'Only a transfer in transit can be received.'
                  : 'Only a draft transfer can be changed.',
              reload: true,
            }
          : undefined,
      conflictFallback: CONFLICT,
      unprocessable: () => undefined,
    }),
  });
}
