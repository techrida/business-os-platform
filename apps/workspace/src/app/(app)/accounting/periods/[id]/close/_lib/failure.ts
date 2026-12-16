import { ErrorBodySchema } from '@bos/contracts';

import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';
import { ApiError } from '@/lib/api';

const words: Record<string, string> = {
  close_item_has_blockers: 'This item still has blockers. Fix them, or waive it with a reason.',
  close_item_not_waivable: 'This item cannot be waived.',
  close_checklist_open: 'Sign every checklist item first.',
  close_check_missing: 'A close check is not installed. Ask an administrator.',
  period_has_blockers: 'A signed item fails its check now. Open it and fix it, or waive it.',
  fiscal_year_periods_open: 'Hard close every month of the year first.',
  retained_earnings_role_missing:
    'Choose a retained earnings account in the chart of accounts first.',
  period_earlier_open: 'Hard close the earlier months first.',
  sole_eligible_reason_required:
    'Nobody else may hard close this month. Give a reason to do it yourself.',
};

export function closeFailure(err: unknown, op: 'load' | 'save') {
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
    message = 'This item changed since you opened it. Reload and try again.';
    reload = true;
  } else if (status === 400 || status === 422) {
    message = detail?.message ?? 'Check what you entered and try again.';
  }

  return {
    message:
      op === 'load' && status === 403 ? 'Your roles do not include the close checklist.' : message,
    status,
    reload,
  };
}
