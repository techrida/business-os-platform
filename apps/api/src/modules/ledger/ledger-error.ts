// The ledger's domain errors (P3 unit U0-B; P7 unit F01 added the posting codes). Kept apart from ledger.service.ts
// so that period-guard.ts and posting-registry.ts, which ledger.service.ts imports, can throw them without an import
// cycle (R-70 D). ledger.service.ts re-exports all three names for existing callers.
import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Domain error codes of the ledger. @bos/contracts has no code list for these yet, so they live here; the body is
 * `{ code, message, details? }` like the other domain errors (NO_ELIGIBLE_APPROVER).
 */
export const LEDGER_ERROR_CODES = {
  OVER_ALLOCATION: HttpStatus.CONFLICT,
  MISMATCHED_ITEMS: HttpStatus.UNPROCESSABLE_ENTITY,
  OPEN_ITEM_CONFLICT: HttpStatus.CONFLICT,
  OPEN_ITEM_NOT_FOUND: HttpStatus.NOT_FOUND,
  ALLOCATION_NOT_FOUND: HttpStatus.NOT_FOUND,
  ALLOCATION_NOT_REVERSIBLE: HttpStatus.UNPROCESSABLE_ENTITY,
  INVALID_AMOUNT: HttpStatus.UNPROCESSABLE_ENTITY,
  REASON_REQUIRED: HttpStatus.UNPROCESSABLE_ENTITY,
  posting_event_unknown: HttpStatus.UNPROCESSABLE_ENTITY,
  posting_components_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  posting_fx_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  posting_already_reversed: HttpStatus.CONFLICT,
  posting_original_missing: HttpStatus.NOT_FOUND,
  PERIOD_CLOSED: HttpStatus.CONFLICT,
  period_not_set_up: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type LedgerErrorCode = keyof typeof LEDGER_ERROR_CODES;

export class LedgerError extends HttpException {
  constructor(
    readonly code: LedgerErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, LEDGER_ERROR_CODES[code]);
  }
}
