import { ApiError } from '@/lib/api';

import { failureWith, type ProcFailure } from '../../../procurement/orders/_lib/failure-core';

const SELF = 'You recorded this payment, so someone else must confirm it.';
const NOT_RECORDER = 'Only the person who recorded this payment can withdraw it.';
const MOVED = { message: 'This payment changed. Reload the page.', reload: true };

/** The words for each code the payout and close-short routes answer with, whatever its status. */
const CODES: Record<string, string> = {
  PAYMENT_REQUEST_NOT_PAYABLE: 'This payment request cannot be paid now.',
  PAYOUT_EXCEEDS_REQUEST: 'The amount is more than is left to pay on this request.',
  PAYOUT_ACCOUNT_CURRENCY: 'This bank account holds a different currency.',
  BANK_ACCOUNT_INVALID: 'This bank account is not an active account of your company.',
  PAYOUT_LINES_INVALID:
    'Check the amounts and the exchange rate: each bill can appear once, and the payment must be worth at least NPR 0.01.',
  DUPLICATE_BANK_REFERENCE: 'Another payment from this account already has this reference.',
  PAYOUT_PROOF_INVALID: 'A proof file was not accepted. Upload it again.',
  PAYOUT_PROOF_REQUIRED: 'Add a proof file that has passed the virus scan before confirming.',
  PAYOUT_EXCEEDS_OPEN_ITEM: 'The bill has less left to pay than this payment.',
  PAYOUT_PENDING: 'Confirm, reject or withdraw the recorded payment first.',
  PAYOUT_REVERSAL_OVERCLAIMS:
    'Another payment request has claimed or paid what this payment released, so reversing it would ask for more than the bill has left. Sort out that request first, then reverse this payment.',
  sole_eligible_reason_required:
    'Nobody else can confirm this payment. Give a reason to confirm it yourself.',
  PERIOD_CLOSED: 'The accounting period of this date is closed.',
  fx_rate_stale:
    "There is no current exchange rate for this currency. Ask Finance to enter today's rate.",
};

/**
 * The code and reason of a refusal, read from the raw body. Not through `ErrorBodySchema`: its reason list does not
 * hold `not_recorder`, and a body it refuses would lose the code as well.
 */
function rawFields(err: ApiError): { code: string; reason: string } {
  const e = (err.body as { error?: Record<string, unknown> } | null | undefined)?.error;
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  return { code: s(e?.code), reason: s(e?.reason) };
}

/** Turns anything a payout action or page caught into words, a reload flag and the key rule. */
export function payoutFailure(err: unknown): ProcFailure {
  if (err instanceof ApiError && err.status === 403) {
    // The API sends the second-person refusals as 403 `forbidden` with a reason; older bodies name them as codes.
    const { code, reason } = rawFields(err);
    const message =
      reason === 'separation_of_duties' || code === 'self_verification'
        ? SELF
        : reason === 'not_recorder' || code === 'not_recorder'
          ? NOT_RECORDER
          : undefined;
    if (message !== undefined) return { message, reload: false, definite: true, status: 403 };
  }
  return failureWith(err, {
    notFound: 'This payment or payment request was not found. Reload the page.',
    noPermission: 'Your roles do not include payments made.',
    conflictFallback: MOVED.message,
    conflict: (code) => {
      if (code === 'invalid_transition' || code === 'conflict') return MOVED;
      const message = code === undefined ? undefined : CODES[code];
      return message === undefined ? undefined : { message, reload: false };
    },
    unprocessable: (code) => (code === undefined ? undefined : CODES[code]),
  });
}
