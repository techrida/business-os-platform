export type RevaluationSide = 'receivable' | 'payable' | 'bank';
export type RevaluationComponentKey =
  'ar_gain' | 'ar_loss' | 'ap_gain' | 'ap_loss' | 'bank_gain' | 'bank_loss';

/** revaluedNpr = roundMoney(openAmount x rateNpr); differenceNpr = revaluedNpr - carryingNpr. */
export function revalue(_input: { openAmount: string; carryingNpr: string; rateNpr: string }): {
  revaluedNpr: string;
  differenceNpr: string;
} {
  throw new Error('not implemented');
}

/** The posting component of one line; null when the difference is 0.00. amount is the absolute difference. */
export function componentOf(
  _side: RevaluationSide,
  _differenceNpr: string,
): { key: RevaluationComponentKey; amount: string } | null {
  throw new Error('not implemented');
}

/** Sum of the gain components and of the loss components of the lines. */
export function revaluationTotals(
  _lines: readonly { side: RevaluationSide; differenceNpr: string }[],
): { gainNpr: string; lossNpr: string } {
  throw new Error('not implemented');
}

/** The newest rate on or before `asOf`, unless it is older than the optional maximum age. */
export function pickRate<R extends { rateDate: string }>(
  _rows: readonly R[],
  _asOf: string,
  _maxAgeDays: number | undefined,
): R | null {
  throw new Error('not implemented');
}

/** Foreign bank balance from ledger lines, preserving amounts and carrying NPR separately. */
export function bankBalance(
  _accountCurrency: string,
  _lines: readonly {
    currency: string;
    amount: string;
    debitNpr: string;
    creditNpr: string;
  }[],
): { openAmount: string; carryingNpr: string } {
  throw new Error('not implemented');
}
