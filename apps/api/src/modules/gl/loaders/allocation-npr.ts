import { Dec } from '@bos/money-rules';

/** The immutable, per-side NPR consumption frozen with an allocation event. */
export interface AllocationConsumption {
  v: 1;
  debitNpr: string;
  creditNpr: string;
}

/** A bounded marker preserves a valid settlement when its historic NPR take cannot be proved. */
export type UnresolvedAllocationConsumption = {
  v: 1;
  unresolved:
    | 'legacy_order_unproven'
    | 'conflicting_postings'
    | 'mixed_version_history'
    | 'malformed_history';
};

const FIXED_NPR = /^-?(?:0|[1-9]\d{0,11})\.\d{2}$/;

function checkedNpr(value: unknown): Dec {
  if (typeof value !== 'string' || !FIXED_NPR.test(value)) {
    throw new Error('allocation consumption must use fixed two-decimal NPR strings');
  }
  return new Dec(value);
}

/** Validate the stored representation without rounding or coercing malformed values. */
export function parseAllocationConsumption(
  value: unknown,
): AllocationConsumption | UnresolvedAllocationConsumption {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('allocation consumption is malformed');
  }
  const row = value as Record<string, unknown>;
  if (row.v !== 1) throw new Error('allocation consumption version is unsupported');
  if (typeof row.unresolved === 'string') {
    if (
      row.unresolved === 'legacy_order_unproven' ||
      row.unresolved === 'conflicting_postings' ||
      row.unresolved === 'mixed_version_history' ||
      row.unresolved === 'malformed_history'
    ) {
      if (Object.keys(row).some((key) => !['v', 'unresolved'].includes(key))) {
        throw new Error('unresolved allocation consumption has unexpected fields');
      }
      return { v: 1, unresolved: row.unresolved };
    }
    throw new Error('allocation consumption reason is unsupported');
  }
  if (Object.keys(row).some((key) => !['v', 'debitNpr', 'creditNpr'].includes(key))) {
    throw new Error('allocation consumption has unexpected fields');
  }
  const debitNpr = checkedNpr(row.debitNpr);
  const creditNpr = checkedNpr(row.creditNpr);
  if (debitNpr.isNegative() !== creditNpr.isNegative()) {
    throw new Error('allocation consumption sides must have the same sign');
  }
  return { v: 1, debitNpr: debitNpr.toFixed(2), creditNpr: creditNpr.toFixed(2) };
}

/**
 * Read the frozen pair. A missing `consumption` key is unproven legacy history, not a take of zero.
 * Malformed or unresolved evidence stays a posting blocker.
 */
export function consumptionForPosting(
  payload: unknown,
):
  | { ok: true; consumption: AllocationConsumption }
  | { ok: false; cause: UnresolvedAllocationConsumption['unresolved'] } {
  const body =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  if (body === null || !Object.prototype.hasOwnProperty.call(body, 'consumption')) {
    return { ok: false, cause: 'legacy_order_unproven' };
  }
  try {
    const parsed = parseAllocationConsumption(body.consumption);
    if ('unresolved' in parsed) return { ok: false, cause: parsed.unresolved };
    return { ok: true, consumption: parsed };
  } catch {
    return { ok: false, cause: 'malformed_history' };
  }
}

/**
 * A reversal payload with no consumption key may still copy the parent journal.
 * A present pair must be the exact sign inverse; anything else conflicts.
 */
export function reversalIdentity(
  parent: AllocationConsumption,
  reversalPayload: unknown,
): 'exact' | 'absent' | 'conflict' {
  const body =
    reversalPayload !== null && typeof reversalPayload === 'object' && !Array.isArray(reversalPayload)
      ? (reversalPayload as Record<string, unknown>)
      : null;
  if (body === null || !Object.prototype.hasOwnProperty.call(body, 'consumption')) return 'absent';
  try {
    const expected = reverseAllocationNpr(parent);
    const parsed = parseAllocationConsumption(body.consumption);
    if ('unresolved' in parsed) return 'conflict';
    return parsed.debitNpr === expected.debitNpr && parsed.creditNpr === expected.creditNpr
      ? 'exact'
      : 'conflict';
  } catch {
    return 'conflict';
  }
}

/** Equal source rates leave an NPR difference to rounding. Unequal rates are realized FX. */
export function fxPostingKind(
  debitRate: string,
  creditRate: string,
  debitNpr: Dec,
  creditNpr: Dec,
): 'gain' | 'loss' | 'residual' | 'none' {
  const diff = creditNpr.minus(debitNpr);
  if (diff.isZero()) return 'none';
  if (new Dec(debitRate).eq(new Dec(creditRate))) return 'residual';
  return diff.gt(0) ? 'gain' : 'loss';
}

/** Return the exact signed per-side takes; unresolved or absent evidence is a posting blocker. */
export function allocationNpr(consumption: unknown): { debitSideNpr: Dec; creditSideNpr: Dec } {
  const parsed = parseAllocationConsumption(consumption);
  if ('unresolved' in parsed) {
    throw new Error(`allocation consumption is unresolved: ${parsed.unresolved}`);
  }
  return { debitSideNpr: new Dec(parsed.debitNpr), creditSideNpr: new Dec(parsed.creditNpr) };
}

/** A reversal must be the exact sign inverse of its original frozen pair. */
export function reverseAllocationNpr(original: unknown): AllocationConsumption {
  const pair = allocationNpr(original);
  return {
    v: 1,
    debitNpr: pair.debitSideNpr.negated().toFixed(2),
    creditNpr: pair.creditSideNpr.negated().toFixed(2),
  };
}

export interface AllocationItemSource {
  sourceType: string;
}

/** Reversal offsets are only the same-source item pairs the payment writers create. */
export function isOffsetAllocation(
  debit: AllocationItemSource,
  credit: AllocationItemSource,
): boolean {
  return (
    debit.sourceType === credit.sourceType &&
    (debit.sourceType === 'payment' || debit.sourceType === 'vendor_payment')
  );
}
