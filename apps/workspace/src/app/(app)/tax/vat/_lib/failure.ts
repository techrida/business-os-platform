import { failureWith, type ProcFailure } from '../../../procurement/orders/_lib/failure-core';

const CODES: Record<string, string> = {
  TAX_RETURN_EXISTS: 'A return for this month already exists. Reload the page.',
  TAX_RETURN_UNPOSTED_EVENTS:
    'Some documents of this month are not in the books yet. Clear the posting exceptions, then prepare again.',
  vat_filing_disabled: 'Filing is switched off until the VAT month rule is confirmed.',
  TAX_RETURN_NOT_PREPARED: 'Prepare the return first.',
  TAX_RETURN_PROOF_REQUIRED: 'Attach a filing proof that has passed the virus check.',
  decided_on_in_future: 'The filing date cannot be after today.',
  TAX_PAYMENT_EXCEEDS_LIABILITY: 'The payment is more than the tax owed for that month.',
  PAYOUT_ACCOUNT_CURRENCY: 'Pay tax from an NPR account.',
  BANK_ACCOUNT_INVALID: 'This account is not an active account of your company.',
  DUPLICATE_BANK_REFERENCE: 'Another payment from this account already has this reference.',
  PAYOUT_PROOF_INVALID: 'A proof file was not accepted. Upload it again.',
  PERIOD_CLOSED: 'The month of the filing date is closed.',
  invalid_transition: 'This return changed. Reload the page.',
  conflict: 'This return was changed by someone else. Reload the page.',
};

export function taxReturnFailure(err: unknown): ProcFailure {
  return failureWith(err, {
    notFound: 'This tax return was not found. Reload the page.',
    noPermission: 'Your roles do not include filing VAT returns and recording tax payments.',
    conflictFallback: 'This return changed. Reload the page.',
    conflict: (code) => {
      if (code === undefined) return undefined;
      const message = CODES[code];
      if (message === undefined) return undefined;
      return {
        message,
        reload:
          code === 'conflict' || code === 'invalid_transition' || code === 'TAX_RETURN_EXISTS',
      };
    },
    unprocessable: (code) => (code === undefined ? undefined : CODES[code]),
  });
}
