import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { periodClosedMessage } from '@/lib/period-closed';

export type ManualJournalOp = 'load' | 'save' | 'submit' | 'discard' | 'reverse';

export interface ManualJournalFailure {
  status: number;
  message: string;
  reload: boolean;
}

const DID_NOT_RESPOND = 'The platform did not respond. Nothing was lost; try again in a moment.';

function fieldsOf(err: ApiError): {
  code?: string;
  message?: string;
  details: Record<string, unknown>;
} {
  const parsed = ErrorBodySchema.safeParse(err.body);
  if (!parsed.success) return { details: {} };
  const error = parsed.data.error;
  return {
    code: error.code,
    message: error.message,
    details:
      'details' in error && typeof error.details === 'object' && error.details !== null
        ? error.details
        : {},
  };
}

const detail = (details: Record<string, unknown>, key: string): string =>
  typeof details[key] === 'string' ? details[key] : '';

export function manualJournalFailure(err: unknown, op: ManualJournalOp): ManualJournalFailure {
  const closed = periodClosedMessage(err);
  if (closed !== null) return { status: 409, message: closed, reload: false };
  if (!(err instanceof ApiError)) return { status: 0, message: DID_NOT_RESPOND, reload: false };

  const { status } = err;
  const { code, message, details } = fieldsOf(err);
  if (status === 401)
    return { status, message: 'Your session ended. Sign in again to continue.', reload: false };
  if (status === 403)
    return {
      status,
      message: 'Your roles do not allow this action. Ask an administrator if you need it.',
      reload: false,
    };
  if (status === 404)
    return {
      status,
      message:
        'We could not find this manual journal. It may have been removed or belong to another entity.',
      reload: true,
    };

  if (code === 'manual_journal_account_invalid') {
    return {
      status,
      message: `Line ${detail(details, 'line')}: choose an active account that takes postings.`,
      reload: false,
    };
  }
  if (code === 'manual_journal_control_account') {
    return {
      status,
      message: `Line ${detail(details, 'line')} is on a control account. Choose its customer or vendor.`,
      reload: false,
    };
  }
  if (code === 'manual_journal_unbalanced') {
    return {
      status,
      message: `Debits and credits must be equal. Debit ${detail(details, 'debitNpr')}, credit ${detail(details, 'creditNpr')}.`,
      reload: false,
    };
  }
  if (code === 'manual_journal_already_reversed') {
    return { status, message: 'This journal was already reversed.', reload: false };
  }
  if (code === 'books_not_started') {
    return {
      status,
      message: 'The books have not been started yet. Ask Finance to start the books first.',
      reload: false,
    };
  }
  if (code === 'NO_ELIGIBLE_APPROVER') {
    return {
      status,
      message:
        'Nobody else may approve this journal. Ask an administrator to add a Finance approver.',
      reload: false,
    };
  }
  if (status === 409 && code === 'conflict') {
    return {
      status,
      message: 'Someone changed this journal. Reload the page and try again.',
      reload: true,
    };
  }
  if (status === 409 && code === 'invalid_transition') {
    return {
      status,
      message: message ?? 'This journal has changed and can no longer be updated here.',
      reload: true,
    };
  }
  if (status === 409) {
    return {
      status,
      message: message ?? 'This journal changed. Reload the page and try again.',
      reload: true,
    };
  }
  if (status === 422 || status === 400) {
    return {
      status,
      message: message ?? 'The platform could not accept this journal as it stands.',
      reload: false,
    };
  }
  return {
    status,
    message:
      op === 'load' ? 'Manual journals did not load. Try again in a moment.' : DID_NOT_RESPOND,
    reload: false,
  };
}
