import { MONEY_LIMITS } from '@bos/contracts';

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
  CHEQUE_NUMBER_TAKEN: 'This cheque number is already registered for this account.',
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

const REQUEST_NUMBER = /^[A-Za-z0-9/._-]{1,40}$/;
// numeric(18,2), as MONEY_LIMITS in the contracts: 16 whole digits, always 2 decimals here.
const MONEY = new RegExp(`^\\d{1,${MONEY_LIMITS.intDigits}}\\.\\d{${MONEY_LIMITS.scale}}$`);

/**
 * The R-89 refusal in words that name the colliding requests and the amounts, when the details are well formed. One
 * malformed request number drops the whole list, so the words never blame part of it for the rest.
 */
function overclaimWords(err: ApiError): string | undefined {
  const d = (err.body as { error?: { details?: Record<string, unknown> } } | null | undefined)
    ?.error?.details;
  const numbers = typeof d?.requestNumbers === 'string' ? d.requestNumbers.split(',') : [];
  const restored = typeof d?.restoredClaim === 'string' ? d.restoredClaim : '';
  const free = typeof d?.freeAmount === 'string' ? d.freeAmount : '';
  if (
    numbers.length === 0 ||
    !numbers.every((n) => REQUEST_NUMBER.test(n)) ||
    !MONEY.test(restored) ||
    !MONEY.test(free)
  ) {
    return undefined;
  }
  return `Reversing this payment would ask for ${restored} on the bill again, but only ${free} is free: ${numbers.join(', ')} ${numbers.length === 1 ? 'has' : 'have'} claimed or paid the rest. Sort out ${numbers.length === 1 ? 'that request' : 'those requests'} first, then reverse this payment.`;
}

/** Turns anything a payout action or page caught into words, a reload flag and the key rule. */
export function payoutFailure(err: unknown): ProcFailure {
  if (err instanceof ApiError && err.status === 409) {
    const words =
      rawFields(err).code === 'PAYOUT_REVERSAL_OVERCLAIMS' ? overclaimWords(err) : undefined;
    if (words !== undefined) return { message: words, reload: false, definite: true, status: 409 };
  }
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
