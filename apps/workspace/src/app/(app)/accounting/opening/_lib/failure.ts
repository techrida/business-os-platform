import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { periodClosedMessage } from '@/lib/period-closed';

export function openingFailure(
  err: unknown,
  _op: 'load' | 'save' | 'submit' | 'upload' | 'commit',
): { message: string; reload: boolean } {
  const closed = periodClosedMessage(err);
  if (closed !== null) return { message: closed, reload: false };
  if (!(err instanceof ApiError))
    return {
      message: 'The platform did not respond. Nothing was lost; try again in a moment.',
      reload: false,
    };
  const parsed = ErrorBodySchema.safeParse(err.body);
  const error = parsed.success ? parsed.data.error : undefined;
  const code = error?.code ?? '';
  const message = error?.message ?? '';
  const details =
    error && 'details' in error && typeof error.details === 'object' ? error.details : {};
  const line = typeof details.line === 'string' ? details.line : '';
  const debit = typeof details.debitNpr === 'string' ? details.debitNpr : '';
  const credit = typeof details.creditNpr === 'string' ? details.creditNpr : '';
  if (code === 'opening_journal_exists')
    return { message: 'The opening balances were already entered. Reload the page.', reload: true };
  if (code === 'opening_inventory_account' || code === 'manual_journal_control_account')
    return { message, reload: false };
  if (code === 'manual_journal_account_invalid')
    return {
      message: `Line ${line}: choose an account that is active on the opening date.`,
      reload: false,
    };
  if (code === 'manual_journal_unbalanced')
    return {
      message: `Debits and credits must be equal. Debit ${debit}, credit ${credit}.`,
      reload: false,
    };
  if (code === 'opening_file_invalid' || code === 'opening_import_has_errors')
    return { message, reload: false };
  if (code === 'opening_import_expired')
    return { message: 'This preview has expired. Upload the file again.', reload: true };
  if (code === 'books_start_date_missing')
    return { message: 'Set the books start date on the Books page first.', reload: false };
  if (code === 'books_live')
    return { message: 'The books are open, so opening balances cannot change.', reload: false };
  if (code === 'books_not_started')
    return {
      message: 'Start the books in trial before you submit the opening journal.',
      reload: false,
    };
  if (code === 'NO_ELIGIBLE_APPROVER')
    return {
      message:
        'Nobody else may approve this journal. Ask an administrator to add a Finance approver.',
      reload: false,
    };
  if (err.status === 413)
    return {
      message: 'The file is larger than 2 MB. Split it and upload the parts one by one.',
      reload: false,
    };
  if (err.status === 415)
    return { message: 'Save the file as CSV (UTF-8) and upload it again.', reload: false };
  if (code === 'conflict')
    return {
      message: 'Someone changed this journal. Reload the page and try again.',
      reload: true,
    };
  return { message: message || 'The platform could not complete this request.', reload: false };
}
