import { Dec, moneyToString, roundMoney } from '@bos/money-rules';

import { shiftDay } from '../../platform/settings/money.service.js';

export type RevaluationSide = 'receivable' | 'payable' | 'bank';
export type RevaluationComponentKey =
  'ar_gain' | 'ar_loss' | 'ap_gain' | 'ap_loss' | 'bank_gain' | 'bank_loss';

export interface RevaluationAllocationTake {
  id: string;
  amount: string;
  date: string;
  reversesAllocationId: string | null;
  /** Per-item NPR taken from the F07 posting loader, including a signed inverse for reversals. */
  consumedNpr: string | null;
}

export type OpenItemThroughResult =
  { ok: true; amount: Dec; npr: Dec } | { ok: false; reason: string };

/**
 * Apply allocation amounts to the foreign amount and verified F07 consumption to NPR through a cutoff.
 * A missing take, unverified parent, or non-inverse reversal refuses the calculation.
 */
export function openItemThrough(
  item: { amount: string; amountNpr: string },
  rows: readonly RevaluationAllocationTake[],
  asOfDate: string,
): OpenItemThroughResult {
  const originalAmount = new Dec(item.amount);
  const originalNpr = new Dec(item.amountNpr);
  let allocatedAmount = new Dec(0);
  let openNpr = originalNpr;
  const takes = new Map<string, { amount: Dec; npr: Dec }>();

  for (const row of rows) {
    if (row.date > asOfDate) continue;
    if (row.consumedNpr === null) {
      return { ok: false, reason: `Allocation ${row.id} has no verified NPR take` };
    }
    const amount = new Dec(row.amount);
    const consumedNpr = new Dec(row.consumedNpr);
    if (row.reversesAllocationId === null) {
      if (!amount.gt(0) || consumedNpr.isNegative()) {
        return { ok: false, reason: `Allocation ${row.id} has an invalid forward take` };
      }
      allocatedAmount = allocatedAmount.plus(amount);
      openNpr = openNpr.minus(consumedNpr);
      takes.set(row.id, { amount, npr: consumedNpr });
    } else {
      const parent = takes.get(row.reversesAllocationId);
      if (
        !parent ||
        !amount.isNegative() ||
        !amount.negated().eq(parent.amount) ||
        !consumedNpr.eq(parent.npr.negated())
      ) {
        return {
          ok: false,
          reason: `Allocation reversal ${row.id} is not the verified inverse of its parent`,
        };
      }
      allocatedAmount = allocatedAmount.plus(amount);
      openNpr = openNpr.minus(consumedNpr);
    }
    if (allocatedAmount.isNegative() || allocatedAmount.gt(originalAmount)) {
      return { ok: false, reason: `Allocation history exceeds the original amount` };
    }
    if (openNpr.isNegative() || openNpr.gt(originalNpr)) {
      return { ok: false, reason: `Allocation history exceeds the original NPR balance` };
    }
  }

  return { ok: true, amount: originalAmount.minus(allocatedAmount), npr: openNpr };
}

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
