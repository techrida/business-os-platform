// The error codes of payouts (P7 unit F11) with their HTTP status. Kept out of payouts.service.ts so the pure rules
// can throw them without importing the service (an import cycle leaves Nest's constructor metadata undefined);
// payouts.service.ts re-exports them.
import { HttpException, HttpStatus } from '@nestjs/common';

export const PAYOUT_ERROR_CODES = {
  PAYMENT_REQUEST_NOT_PAYABLE: HttpStatus.CONFLICT,
  PAYOUT_EXCEEDS_REQUEST: HttpStatus.CONFLICT,
  PAYOUT_ACCOUNT_CURRENCY: HttpStatus.CONFLICT,
  PAYOUT_LINES_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  DUPLICATE_BANK_REFERENCE: HttpStatus.CONFLICT,
  PAYOUT_PROOF_REQUIRED: HttpStatus.CONFLICT,
  PAYOUT_EXCEEDS_OPEN_ITEM: HttpStatus.CONFLICT,
  PAYOUT_PROOF_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  PAYOUT_PENDING: HttpStatus.CONFLICT,
  // R-89: the reversal would re-open a closed-short request whose released remainder another request now claims.
  PAYOUT_REVERSAL_OVERCLAIMS: HttpStatus.CONFLICT,
  PAYOUT_IN_RECONCILIATION: HttpStatus.CONFLICT,
  sole_eligible_reason_required: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type PayoutErrorCode = keyof typeof PAYOUT_ERROR_CODES;

export class PayoutError extends HttpException {
  constructor(
    readonly code: PayoutErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, PAYOUT_ERROR_CODES[code]);
  }
}
