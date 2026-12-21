import { inventoryFailure } from '@/components/supply/inventory-failure';

/** Every code the adjustment routes word themselves in section 8 Errors. */
const API_WORDED: ReadonlySet<string> = new Set([
  'not_found',
  'conflict',
  'invalid_transition',
  'bad_request',
  'item_not_stock',
  'serials_required',
  'batch_required',
  'serial_not_available',
  'evidence_required',
  'document_infected',
  'approval_workflow_missing',
  'stock_date_in_future',
  'NO_ELIGIBLE_APPROVER',
]);

export const NO_ADJUSTMENT_WRITE = 'Your roles do not include stock adjustments.';

export function adjustmentFailure(err: unknown): string {
  return inventoryFailure(err, {
    apiWorded: API_WORDED,
    noPermission: NO_ADJUSTMENT_WRITE,
    fallback: 'The adjustment could not be saved. Try again.',
  }).message;
}
