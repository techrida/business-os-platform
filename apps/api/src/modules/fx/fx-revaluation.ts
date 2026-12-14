import { Dec, moneyToString, roundMoney } from '@bos/money-rules';

import { shiftDay } from '../../platform/settings/money.service.js';

export type RevaluationSide = 'receivable' | 'payable' | 'bank';
export type RevaluationComponentKey =
  'ar_gain' | 'ar_loss' | 'ap_gain' | 'ap_loss' | 'bank_gain' | 'bank_loss';

/** revaluedNpr = roundMoney(openAmount x rateNpr); differenceNpr = revaluedNpr - carryingNpr. */
export function revalue(input: { openAmount: string; carryingNpr: string; rateNpr: string }): {
  revaluedNpr: string;
  differenceNpr: string;
} {
  const revalued = roundMoney(new Dec(input.openAmount).times(new Dec(input.rateNpr)));
  return {
    revaluedNpr: moneyToString(revalued),
    differenceNpr: moneyToString(revalued.minus(new Dec(input.carryingNpr))),
  };
}

/** The posting component of one line; null when the difference is 0.00. amount is the absolute difference. */
export function componentOf(
  side: RevaluationSide,
  differenceNpr: string,
): { key: RevaluationComponentKey; amount: string } | null {
  const difference = new Dec(differenceNpr);
  if (difference.isZero()) return null;

  const isGain = side === 'payable' ? difference.lt(0) : difference.gt(0);
  const sidePrefix = side === 'receivable' ? 'ar' : side === 'payable' ? 'ap' : 'bank';
  return {
    key: `${sidePrefix}_${isGain ? 'gain' : 'loss'}` as RevaluationComponentKey,
    amount: moneyToString(difference.abs()),
  };
}

/** Sum of the gain components and of the loss components of the lines. */
export function revaluationTotals(
  lines: readonly { side: RevaluationSide; differenceNpr: string }[],
): { gainNpr: string; lossNpr: string } {
  let gain = new Dec(0);
  let loss = new Dec(0);
  for (const line of lines) {
    const component = componentOf(line.side, line.differenceNpr);
    if (component === null) continue;
    if (component.key.endsWith('_gain')) gain = gain.plus(new Dec(component.amount));
    else loss = loss.plus(new Dec(component.amount));
  }
  return { gainNpr: moneyToString(gain), lossNpr: moneyToString(loss) };
}

/** The newest rate on or before `asOf`, unless it is older than the optional maximum age. */
export function pickRate<R extends { rateDate: string }>(
  rows: readonly R[],
  asOf: string,
  maxAgeDays: number | undefined,
): R | null {
  let latest: R | null = null;
  for (const row of rows) {
    if (row.rateDate > asOf) continue;
    if (latest === null || row.rateDate > latest.rateDate) latest = row;
  }
  if (latest === null) return null;
  if (maxAgeDays !== undefined && latest.rateDate < shiftDay(asOf, -maxAgeDays)) return null;
  return latest;
}

/** Foreign bank balance from ledger lines, preserving amounts and carrying NPR separately. */
export function bankBalance(
  accountCurrency: string,
  lines: readonly {
    currency: string;
    amount: string;
    debitNpr: string;
    creditNpr: string;
  }[],
): { openAmount: string; carryingNpr: string } {
  let openAmount = new Dec(0);
  let carryingNpr = new Dec(0);
  for (const line of lines) {
    const debitNpr = new Dec(line.debitNpr);
    const creditNpr = new Dec(line.creditNpr);
    carryingNpr = carryingNpr.plus(debitNpr).minus(creditNpr);
    if (line.currency !== accountCurrency) continue;
    const amount = new Dec(line.amount);
    openAmount = openAmount.plus(debitNpr.gt(0) ? amount : amount.negated());
  }
  return { openAmount: moneyToString(openAmount), carryingNpr: moneyToString(carryingNpr) };
}
