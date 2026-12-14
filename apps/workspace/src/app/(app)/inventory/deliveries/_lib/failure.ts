import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

import { failureWith, type ProcFailure } from '../../../procurement/orders/_lib/failure-core';
import { NO_PREPARE_ACCESS } from './model';

/** What the person was doing when a delivery order call was refused. */
export type DeliveryOp = 'load' | 'plan' | 'create' | 'reserve' | 'release' | 'cancel';

/** The codes the delivery order API words itself, shown as the API wrote them. */
const API_WORDED: ReadonlySet<string> = new Set([
  'over_delivery',
  'stock_insufficient',
  'serial_not_available',
  'serials_required',
  'batch_required',
  'item_not_stock',
  'item_retired',
  'unprocessable',
]);

/** The sentence for a 409 `invalid_transition`, keyed on the operation. */
const MOVED: Readonly<Record<DeliveryOp, string>> = {
  plan: 'Only a confirmed sales order can be delivered.',
  create: 'Only a confirmed sales order can be delivered.',
  reserve: 'Only a draft delivery order can be reserved. Reload to see where it stands.',
  release: 'Only a reserved delivery order can be released. Reload to see where it stands.',
  cancel: 'This delivery order can no longer be cancelled. Reload to see where it stands.',
  load: 'This delivery order changed since you opened it. Reload and try again.',
};

const NOT_FOUND =
  'This delivery order or sales order was not found. It may belong to another company.';
export const CONFLICT = 'This delivery order changed since you opened it. Reload and try again.';

export function deliveryFailure(err: unknown, op: DeliveryOp): ProcFailure {
  if (err instanceof ApiError) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success) {
      const { code, message } = parsed.data.error;
      if (API_WORDED.has(code)) {
        return { message, reload: code === 'over_delivery', definite: true, status: err.status };
      }
    }
  }
  return failureWith(err, {
    notFound: NOT_FOUND,
    noPermission: NO_PREPARE_ACCESS,
    conflict: (code) =>
      code === 'invalid_transition' ? { message: MOVED[op], reload: true } : undefined,
    conflictFallback: CONFLICT,
    unprocessable: () => undefined,
  });
}
