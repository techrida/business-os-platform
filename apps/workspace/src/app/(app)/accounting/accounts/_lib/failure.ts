import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';

const words: Record<string, string> = {
  gl_account_code_taken: 'That code is already used by another account.',
  gl_account_has_lines:
    'This account already has journal lines, so it cannot change whether it is postable or a control account.',
  gl_account_in_use:
    'This account is still used by a role, a link or a child account. Change those first.',
  gl_chart_not_empty: 'The chart already has accounts.',
  gl_account_parent_invalid: 'Choose a parent that is a heading of the same type.',
  gl_role_account_type_mismatch: 'This role needs an account of another type.',
  gl_role_account_not_postable: 'Choose a postable, active account.',
  gl_link_purpose_invalid: 'These rows cannot be linked yet.',
  NO_ELIGIBLE_APPROVER:
    'No other Finance person can approve this change. Ask an administrator to add one.',
};
export function glFailure(err: unknown, op: 'load' | 'save' | 'withdraw') {
  const status = err instanceof ApiError ? err.status : 0;
  const parsed = ErrorBodySchema.safeParse(err instanceof ApiError ? err.body : null);
  const detail = parsed.success ? parsed.data.error : undefined;
  let message = 'The platform did not respond. Nothing was lost; try again in a moment.';
  let reload = false;
  if (status === 401) message = 'Your session ended. Sign in again to continue.';
  else if (status === 403)
    message =
      detail?.reason === 'not_requester'
        ? 'Only the person who asked for this change can withdraw it.'
        : 'Your roles do not allow this. Ask an administrator if you need it.';
  else if (status === 404) message = 'We could not find that chart record.';
  else if (status === 409 && isIdempotencyInProgress(err))
    message = 'The first attempt is still being processed. Wait a moment, then try again.';
  else if ((status === 409 || status === 422) && detail?.code && words[detail.code])
    message = words[detail.code]!;
  else if (status === 409) {
    message = 'The chart changed since you opened it. Reload and try again.';
    reload = true;
  } else if (status === 400 || status === 422)
    message = detail?.message ?? 'Check what you entered and try again.';
  return {
    message:
      op === 'load' && status === 403
        ? 'Your roles do not include the chart of accounts.'
        : message,
    status,
    reload,
  };
}
