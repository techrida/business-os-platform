import { failureWith, type ProcFailure } from '../../../procurement/orders/_lib/failure-core';

const WORDS: Record<string, { message: string; reload?: boolean }> = {
  HANDOFF_NOT_OPEN: {
    message: 'This item is no longer waiting for payment. Reload the page.',
    reload: true,
  },
  handoff_already_picked: {
    message: 'Someone else just recorded this item. Reload the page.',
    reload: true,
  },
  PAYOUT_LINES_INVALID: { message: 'Choose items of one employee only.' },
  EMPLOYEE_BANK_ACCOUNT_MISSING: {
    message: 'This employee has no bank account. Ask HR to add one, or pay by cheque or cash.',
  },
  PAYOUT_ACCOUNT_CURRENCY: { message: 'Choose an account in NPR.' },
  BANK_ACCOUNT_INVALID: { message: 'This bank account is not an active account of your company.' },
  DUPLICATE_BANK_REFERENCE: {
    message: 'Another payment from this account already has this reference.',
  },
  PAYOUT_PROOF_INVALID: { message: 'A proof file was not accepted. Upload it again.' },
};

export function employeePayoutFailure(err: unknown): ProcFailure {
  return failureWith(err, {
    notFound: 'This employee payment was not found. Reload the page.',
    noPermission: 'Your roles do not include employee payments.',
    conflictFallback: 'This item is no longer waiting for payment. Reload the page.',
    conflict: (code) => {
      const words = code === undefined ? undefined : WORDS[code];
      return words === undefined
        ? undefined
        : { message: words.message, reload: words.reload ?? false };
    },
    unprocessable: (code) => (code === undefined ? undefined : WORDS[code]?.message),
  });
}
