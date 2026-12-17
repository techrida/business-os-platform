import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { periodClosedMessage } from '@/lib/period-closed';

const DID_NOT_RESPOND = 'The platform did not respond. Nothing was lost; try again in a moment.';

export function reconciliationFailure(
  err: unknown,
  op: 'load' | 'save',
): { message: string; reload?: boolean } {
  const closed = periodClosedMessage(err);
  if (closed !== null) return { message: closed };
  if (!(err instanceof ApiError)) return { message: DID_NOT_RESPOND };

  const parsed = ErrorBodySchema.safeParse(err.body);
  const error = parsed.success ? parsed.data.error : undefined;
  const code = error?.code ?? '';
  const fallback = error?.message || 'The platform could not complete this request.';

  if (err.status === 401) return { message: 'Your session ended. Sign in again to continue.' };
  if (err.status === 403) return { message: 'Your roles do not include bank reconciliations.' };
  if (err.status === 404)
    return { message: 'This reconciliation was not found. Reload the page.', reload: true };

  switch (code) {
    case 'RECONCILIATION_OPEN_EXISTS':
      return { message: 'This account already has a reconciliation in progress.' };
    case 'RECONCILIATION_DATE_BEFORE_LAST':
      return { message: 'Choose a date after the last reconciliation of this account.' };
    case 'MATCH_ITEM_TAKEN':
      return { message: 'A line you chose is already matched. Reload the page.', reload: true };
    case 'MATCH_AMOUNT_MISMATCH':
      return { message: 'The two sides do not add up to the same amount.' };
    case 'RECONCILIATION_NOT_BALANCED':
      return { message: 'The difference must be 0.00 to submit.' };
    case 'RECONCILIATION_LATER_EXISTS':
      return { message: 'Only the latest reconciliation of this account can be reopened.' };
    case 'NO_ELIGIBLE_APPROVER':
      return {
        message:
          'No other Finance person can approve this reconciliation. Ask an administrator to add one.',
      };
    case 'conflict':
    case 'invalid_transition':
      return { message: 'This reconciliation changed. Reload the page.', reload: true };
  }

  if (err.status === 409)
    return {
      message: op === 'load' ? 'This reconciliation changed. Reload the page.' : fallback,
      reload: true,
    };
  return { message: fallback };
}
