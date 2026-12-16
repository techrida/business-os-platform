import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

import { NO_COUNT_ACCESS } from './model';

const API_WORDED = new Set([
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

const FALLBACK = 'The count could not be saved. Try again.';

export { NO_COUNT_ACCESS };

export function countFailure(err: unknown): string {
  if (err instanceof ApiError) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success) {
      const { code, message, reason } = parsed.data.error;
      if (err.status === 403 && reason === 'separation_of_duties') {
        return 'Someone other than the only counter must review this count.';
      }
      if (err.status === 403) return NO_COUNT_ACCESS;
      if (API_WORDED.has(code)) return message;
    }
  }
  return FALLBACK;
}
