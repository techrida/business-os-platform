import { inventoryFailure } from '@/components/supply/inventory-failure';

import { NO_COUNT_ACCESS } from './model';

const API_WORDED: ReadonlySet<string> = new Set([
  'not_found',
  'conflict',
  'invalid_transition',
  'bad_request',
  'serials_required',
  'evidence_required',
  'document_infected',
  'serial_not_available',
  'approval_workflow_missing',
  'stock_date_in_future',
  'NO_ELIGIBLE_APPROVER',
]);

export { NO_COUNT_ACCESS };

export function countFailure(err: unknown): string {
  return inventoryFailure(err, {
    apiWorded: API_WORDED,
    noPermission: NO_COUNT_ACCESS,
    sodMessage: 'Someone other than the only counter must review this count.',
    fallback: 'The count could not be saved. Try again.',
  }).message;
}
