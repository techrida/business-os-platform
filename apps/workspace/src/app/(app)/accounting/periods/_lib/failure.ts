import { ErrorBodySchema } from '@bos/contracts';

import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';
import { ApiError } from '@/lib/api';

const words: Record<string, string> = {
  fiscal_year_exists: 'That fiscal year already exists.',
  fiscal_year_not_adjacent: 'Create the year right after the newest one.',
  books_not_live: 'Periods can be closed once the books are live.',
  period_earlier_open: 'Hard close the earlier months first.',
  close_check_missing: 'A close check is not installed. Ask an administrator.',
  period_has_blockers: 'Some close checks are not done yet.',
  reopen_already_requested: 'A reopen of this month is already waiting for approval.',
  workflow_incompatible:
    'The period reopen workflow must include Founder approval. Ask an administrator to update it.',
  sole_eligible_reason_required:
    'Nobody else may hard close this month. Give a reason to do it yourself.',
  NO_ELIGIBLE_APPROVER: 'Nobody can approve this reopen. Ask an administrator.',
};

export function periodsFailure(err: unknown, op: 'load' | 'save') {
  const status = err instanceof ApiError ? err.status : 0;
  const parsed = ErrorBodySchema.safeParse(err instanceof ApiError ? err.body : null);
  const detail = parsed.success ? parsed.data.error : undefined;
  let message = 'The platform did not respond. Nothing was lost; try again in a moment.';
  let reload = false;

  if (status === 401) {
    message = 'Your session ended. Sign in again to continue.';
  } else if (status === 403) {
    message =
      detail?.reason === 'separation_of_duties'
        ? 'Another person must hard close a month you soft closed.'
        : 'Your roles do not allow this. Ask an administrator if you need it.';
  } else if (status === 404) {
    message = 'We could not find that period.';
  } else if (status === 409 && isIdempotencyInProgress(err)) {
    message = 'The first attempt is still being processed. Wait a moment, then try again.';
  } else if ((status === 409 || status === 422) && detail?.code && words[detail.code]) {
    message = words[detail.code]!;
  } else if (status === 409) {
    message = 'This period changed since you opened it. Reload and try again.';
    reload = true;
  } else if (status === 400 || status === 422) {
    message = detail?.message ?? 'Check what you entered and try again.';
  }

  return {
    message:
      op === 'load' && status === 403 ? 'Your roles do not include accounting periods.' : message,
    status,
    reload,
  };
}
