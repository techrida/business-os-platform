// Finance's named error codes (F00; names/finance/api.md). Each passes the filter only with its own status: the
// 409 codes on a 409 and the 422 codes on a 422. Any other status reads as the plain code of that status.

export const FINANCE_CONFLICT_CODES = [] as const;

export const FINANCE_UNPROCESSABLE_CODES = [] as const;

export type FinanceErrorCode =
  (typeof FINANCE_CONFLICT_CODES)[number] | (typeof FINANCE_UNPROCESSABLE_CODES)[number];

/** The message shown when the thrown error carries none. */
export const FINANCE_ERROR_MESSAGES: Record<FinanceErrorCode, string> = {};
