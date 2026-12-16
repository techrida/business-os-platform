import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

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

export const NO_RETURN_WRITE = 'Your roles do not include returns.';

export interface ReturnFailure {
  message: string;
  reload?: boolean;
  definite?: boolean;
}

export function returnFailure(err: unknown, action: 'load' | 'save'): ReturnFailure {
  const fallback =
    action === 'load'
      ? 'The return could not be loaded. Try again.'
      : 'The return could not be saved. Try again.';
  if (!(err instanceof ApiError)) return { message: fallback };
  if (err.status === 403) return { message: NO_RETURN_WRITE };
  const parsed = ErrorBodySchema.safeParse(err.body);
  if (!parsed.success) return { message: fallback };
  const error = parsed.data.error;
  if (error.code === 'PERIOD_CLOSED') {
    return {
      message: 'The accounting period for that date is closed. Choose another date or ask Finance.',
      definite: true,
    };
  }
  if (API_WORDED.has(error.code)) {
    return {
      message: error.message,
      definite: true,
      ...(error.code === 'conflict' ? { reload: true } : {}),
    };
  }
  return { message: fallback };
}
