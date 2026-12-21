import type { ProcFailure } from '../../../procurement/orders/_lib/failure-core';
import { inventoryFailure } from '@/components/supply/inventory-failure';

import { NO_MOVE_ACCESS } from './model';

const API_WORDED: ReadonlySet<string> = new Set([
  'stock_insufficient',
  'serial_not_available',
  'serials_required',
  'batch_required',
  'stock_date_in_future',
  'item_not_stock',
  'item_retired',
  'over_return',
  'unprocessable',
  'PERIOD_CLOSED',
]);

const CONFLICT = 'This issue changed since you opened it. Reload and try again.';

export function issueFailure(err: unknown): ProcFailure {
  return inventoryFailure(err, {
    apiWorded: API_WORDED,
    onParsed: (error, status) =>
      error.code === 'PERIOD_CLOSED' && !error.message
        ? {
            message:
              'The accounting period for this date is closed. Choose a date in an open period.',
            reload: false,
            definite: true,
            status,
          }
        : undefined,
    words: (parsed) => ({
      notFound: 'This issue was not found. It may belong to another company.',
      noPermission: NO_MOVE_ACCESS,
      conflict: (code) =>
        code === 'invalid_transition'
          ? { message: parsed?.message ?? CONFLICT, reload: true }
          : undefined,
      conflictFallback: CONFLICT,
      unprocessable: () => undefined,
    }),
  });
}
