import { inventoryFailure } from '@/components/supply/inventory-failure';

/** Words for a refusal from the stock return routes (unit S34 section 8). */
const API_WORDED: ReadonlySet<string> = new Set([
  'over_return',
  'invalid_transition',
  'serials_required',
  'serial_not_available',
  'bad_request',
  'conflict',
  'stock_date_in_future',
]);
const RELOAD_CODES: ReadonlySet<string> = new Set(['conflict']);

export const NO_RETURN_WRITE = 'Your roles do not include returns.';

export interface ReturnFailure {
  message: string;
  reload?: boolean;
  definite?: boolean;
}

export function returnFailure(err: unknown, action: 'load' | 'save'): ReturnFailure {
  return inventoryFailure(err, {
    apiWorded: API_WORDED,
    reloadCodes: RELOAD_CODES,
    onParsed: (error, status) =>
      error.code === 'PERIOD_CLOSED'
        ? {
            message:
              'The accounting period for that date is closed. Choose another date or ask Finance.',
            reload: false,
            definite: true,
            status,
          }
        : undefined,
    noPermission: NO_RETURN_WRITE,
    fallback:
      action === 'load'
        ? 'The return could not be loaded. Try again.'
        : 'The return could not be saved. Try again.',
  });
}
