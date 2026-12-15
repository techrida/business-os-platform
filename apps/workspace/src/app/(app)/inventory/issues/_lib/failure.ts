import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

import { failureWith, type ProcFailure } from '../../../procurement/orders/_lib/failure-core';
import { NO_MOVE_ACCESS } from './model';

export type IssueOp = 'load' | 'create' | 'update' | 'post' | 'discard' | 'reverse';

const API_WORDED = new Set([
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

export function issueFailure(err: unknown, _op: IssueOp): ProcFailure {
  const parsed = err instanceof ApiError ? ErrorBodySchema.safeParse(err.body) : undefined;
  if (err instanceof ApiError && parsed?.success && API_WORDED.has(parsed.data.error.code)) {
    const message =
      parsed.data.error.code === 'PERIOD_CLOSED' && !parsed.data.error.message
        ? 'The accounting period for this date is closed. Choose a date in an open period.'
        : parsed.data.error.message;
    return { message, reload: false, definite: true, status: err.status };
  }
  return failureWith(err, {
    notFound: 'This issue was not found. It may belong to another company.',
    noPermission: NO_MOVE_ACCESS,
    conflict: (code) => {
      if (code !== 'invalid_transition') return undefined;
      const message = parsed?.success ? parsed.data.error.message : undefined;
      return {
        message: message ?? 'This issue changed since you opened it. Reload and try again.',
        reload: true,
      };
    },
    conflictFallback: 'This issue changed since you opened it. Reload and try again.',
    unprocessable: () => undefined,
  });
}
