import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

const PASS_THROUGH = new Set([
  'conflict',
  'item_not_stock',
  'bad_request',
  'not_found',
  'invalid_transition',
]);

export function reorderFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return 'The change could not be saved. Try again.';
  const parsed = ErrorBodySchema.safeParse(error.body);
  if (!parsed.success) return 'The change could not be saved. Try again.';
  const detail = parsed.data.error;
  if (detail.code === 'forbidden') return 'Your roles do not allow this.';
  if (PASS_THROUGH.has(detail.code)) return detail.message;
  return 'The change could not be saved. Try again.';
}
