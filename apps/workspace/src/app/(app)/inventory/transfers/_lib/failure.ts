import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

import { failureWith, type ProcFailure } from '../../../procurement/orders/_lib/failure-core';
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

const NOT_FOUND = 'This transfer was not found. It may belong to another company.';
const CONFLICT = 'This transfer changed since you opened it. Reload and try again.';

export function transferFailure(err: unknown, op: TransferOp): ProcFailure {
  if (err instanceof ApiError) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success && API_WORDED.has(parsed.data.error.code)) {
      return {
        message: parsed.data.error.message,
        reload:
          parsed.data.error.code === 'stock_insufficient' ||
          parsed.data.error.code === 'serial_not_available',
        definite: true,
        status: err.status,
      };
    }
  }
  return failureWith(err, {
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
  });
}
