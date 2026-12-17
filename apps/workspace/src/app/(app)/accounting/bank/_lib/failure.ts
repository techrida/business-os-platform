import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

import { failureWith, type ProcFailure } from '../../../procurement/orders/_lib/failure-core';

const WORDS: Record<string, string> = {
  BANK_ENTRY_ACCOUNTS_INVALID: "Choose two different active accounts in the entry's currency.",
  FX_RATE_REQUIRED: 'Enter the exchange rate with its source and date, or leave all three empty.',
  self_verification: 'You recorded this entry, so someone else must confirm it.',
  sole_eligible_reason_required:
    'Nobody else can confirm this entry. Give a reason to confirm it yourself.',
  CHEQUE_NUMBER_TAKEN: 'This cheque number is already registered for this account.',
  CHEQUE_SOURCE_NOT_REVERSIBLE: 'The payment of this cheque cannot be reversed now.',
  DEPOSIT_ALREADY_ASSIGNED: 'This receipt already has a deposit account.',
  DEPOSIT_ACCOUNT_CURRENCY: 'This account holds another currency than the receipt.',
  BANK_ACCOUNT_INVALID: 'Choose an active account of this company.',
  PERIOD_CLOSED: 'The accounting period of this date is closed.',
  fx_rate_stale:
    "There is no current exchange rate for this currency. Ask Finance to enter today's rate.",
};

export function bankFailure(err: unknown): ProcFailure {
  if (err instanceof ApiError && err.status === 403) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success && parsed.data.error.code === 'self_verification') {
      return {
        message: WORDS.self_verification!,
        reload: false,
        definite: true,
        status: 403,
      };
    }
  }
  return failureWith(err, {
    notFound: 'This bank or cash account was not found. Reload the page.',
    noPermission: 'Your roles do not include this action.',
    conflictFallback: 'This record changed. Reload the page.',
    conflict: (code) => {
      if (code === 'invalid_transition' || code === 'conflict') {
        return { message: 'This record changed. Reload the page.', reload: true };
      }
      const message = code === undefined ? undefined : WORDS[code];
      return message === undefined ? undefined : { message, reload: false };
    },
    unprocessable: (code) => (code === undefined ? undefined : WORDS[code]),
  });
}
