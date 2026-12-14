import { failureWith, type ProcFailure } from '../../../procurement/orders/_lib/failure-core';

const MOVED = 'This payment batch changed. Reload the page.';

const CODES: Record<string, string> = {
  BATCH_PAYOUT_NOT_ELIGIBLE: 'One or more payments are no longer eligible for this batch.',
  BATCH_MIXED_CURRENCY: 'A batch can contain payments in one currency only.',
  BATCH_PAYEE_BANK_MISSING: 'A payee is missing bank account details.',
  BATCH_NOT_EXPORTED: 'Export the bank file before confirming the batch.',
  PAYOUT_PROOF_REQUIRED: 'Every payment needs proof that passed the virus scan.',
  sole_eligible_reason_required: 'Give a reason when nobody else may confirm this batch.',
};

export function batchFailure(err: unknown): ProcFailure {
  return failureWith(err, {
    notFound: 'This payment batch was not found. Reload the page.',
    noPermission: 'Your roles do not include payments made.',
    conflictFallback: MOVED,
    conflict: (code) => {
      const message = code === undefined ? undefined : CODES[code];
      return message === undefined ? undefined : { message, reload: true };
    },
    unprocessable: (code) => (code === undefined ? undefined : CODES[code]),
  });
}
