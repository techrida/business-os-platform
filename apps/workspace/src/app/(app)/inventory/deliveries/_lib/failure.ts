import type { ProcFailure } from '../../../procurement/orders/_lib/failure-core';
import { inventoryFailure } from '@/components/supply/inventory-failure';

import { NO_PREPARE_ACCESS } from './model';

/** What the person was doing when a delivery order call was refused. */
export type DeliveryOp =
  'load' | 'plan' | 'create' | 'reserve' | 'release' | 'cancel' | 'dispatch' | 'acknowledge';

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
  'stock_date_in_future',
  'evidence_required',
  'document_infected',
]);
const RELOAD_CODES: ReadonlySet<string> = new Set(['over_delivery']);
const NON_DEFINITE_CODES: ReadonlySet<string> = new Set(['evidence_required']);

/** The sentence for a 409 `invalid_transition`, keyed on the operation. */
const MOVED: Readonly<Record<DeliveryOp, string>> = {
  plan: 'Only a confirmed sales order can be delivered.',
  create: 'Only a confirmed sales order can be delivered.',
  reserve: 'Only a draft delivery order can be reserved. Reload to see where it stands.',
  release: 'Only a reserved delivery order can be released. Reload to see where it stands.',
  cancel: 'This delivery order can no longer be cancelled. Reload to see where it stands.',
  dispatch: 'Only a reserved delivery order can be dispatched. Reload to see where it stands.',
  acknowledge:
    'Only a dispatched delivery order can be recorded as delivered. Reload to see where it stands.',
  load: 'This delivery order changed since you opened it. Reload and try again.',
};

const NOT_FOUND =
  'This delivery order or sales order was not found. It may belong to another company.';
export const CONFLICT = 'This delivery order changed since you opened it. Reload and try again.';

export function deliveryFailure(err: unknown, op: DeliveryOp): ProcFailure {
  return inventoryFailure(err, {
    apiWorded: API_WORDED,
    reloadCodes: RELOAD_CODES,
    nonDefiniteCodes: NON_DEFINITE_CODES,
    onParsed: (error) => {
      if (op !== 'dispatch') return undefined;
      if (error.code === 'delivery_hold') {
        return {
          message: 'Dispatch is blocked: the order is on hold',
          reload: true,
          definite: true,
          status: 409,
        };
      }
      if (error.code === 'sales_order_not_open') {
        return { message: error.message, reload: true, definite: true, status: 409 };
      }
      if (error.code === 'PERIOD_CLOSED') {
        const accountingDate =
          typeof error.details === 'object' &&
          error.details !== null &&
          'accountingDate' in error.details &&
          typeof error.details.accountingDate === 'string'
            ? error.details.accountingDate
            : undefined;
        return {
          message: accountingDate
            ? `The books are closed for ${accountingDate}. Choose a later dispatch date or ask Finance.`
            : 'The books are closed for that date. Choose a later dispatch date or ask Finance.',
          reload: false,
          definite: true,
          status: 409,
        };
      }
      return undefined;
    },
    words: () => ({
      notFound: NOT_FOUND,
      noPermission: NO_PREPARE_ACCESS,
      conflict: (code) =>
        code === 'invalid_transition' ? { message: MOVED[op], reload: true } : undefined,
      conflictFallback: CONFLICT,
      unprocessable: () => undefined,
    }),
  });
}
