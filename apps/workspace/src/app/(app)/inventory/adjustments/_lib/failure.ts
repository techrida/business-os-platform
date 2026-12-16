import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

/**
 * Words for a refusal from the stock adjustment routes. The messages of the API's own error table
 * (unit S32 section 8) are shown as the API sent them; a 403 and anything unrecognised are worded
 * here, so a status the screen does not know never reaches the person as a bare code.
 */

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
const FALLBACK = 'The adjustment could not be saved. Try again.';

export function adjustmentFailure(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return NO_ADJUSTMENT_WRITE;
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success && API_WORDED.has(parsed.data.error.code)) {
      return parsed.data.error.message;
    }
  }
  return FALLBACK;
}
