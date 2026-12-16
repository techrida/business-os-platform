import type { PostingComponent } from '@bos/contracts';
import { Dec, roundMoney, splitByCoverage } from '@bos/money-rules';

export interface ReceiptLot {
  receiptLineId: string;
  receiptId: string;
  receivedOn: string;
  /** Forward quantity plus the (negative) quantities of its confirmed reversal lines; above zero. */
  netQuantity: string;
  /** Forward stock value plus the (negative) values of its reversal lines. */
  netValueNpr: string;
}
export interface LotPart {
  receiptLineId: string;
  quantity: Dec;
  valueNpr: Dec;
}
/** Value of the first `quantity` units of a lot: the whole lot takes its whole value, otherwise rounded half-up. */
export function lotValueOf(lot: ReceiptLot, quantity: Dec): Dec {
  const n = new Dec(lot.netQuantity);
  const v = new Dec(lot.netValueNpr);
  if (quantity.lessThanOrEqualTo(0)) return new Dec(0);
  if (quantity.greaterThanOrEqualTo(n)) return v;
  return roundMoney(v.times(quantity).div(n));
}
/** Spreads `quantity` units over `lots` (oldest first) starting after `alreadyBilled` units. */
export function fillLots(
  lots: readonly ReceiptLot[],
  alreadyBilled: Dec,
  quantity: Dec,
): { parts: LotPart[]; beyond: Dec } {
  const start = alreadyBilled;
  const end = alreadyBilled.plus(quantity);
  let s = new Dec(0);
  const parts: LotPart[] = [];
  for (const lot of lots) {
    const e = s.plus(lot.netQuantity);
    const lo = Dec.max(start, s);
    const hi = Dec.min(end, e);
    if (hi.greaterThan(lo)) {
      parts.push({
        receiptLineId: lot.receiptLineId,
        quantity: hi.minus(lo),
        valueNpr: lotValueOf(lot, hi.minus(s)).minus(lotValueOf(lot, lo.minus(s))),
      });
    }
    s = e;
  }
  const covered = parts.reduce((sum, part) => sum.plus(part.quantity), new Dec(0));
  return { parts, beyond: quantity.minus(covered) };
}

export interface LineVarianceInput {
  /** The bill line's cost in NPR: billComponentAmounts(...).expenseNpr. */
  expenseNpr: Dec;
  grniClearedNpr: Dec;
  billedQuantity: Dec;
  coveredQuantity: Dec;
  /** The item's pool value now (after earlier lines of the same bill), for the cap on a decrease. */
  poolValueNpr: Dec;
}
export interface LineVariance {
  varianceNpr: Dec;
  toStockNpr: Dec;
  toPpvNpr: Dec;
}
export function lineVariance(input: LineVarianceInput): LineVariance {
  const varianceNpr = input.expenseNpr.minus(input.grniClearedNpr);
  const split = splitByCoverage(varianceNpr, input.billedQuantity, input.coveredQuantity);
  let toStockNpr = split.toStockNpr;
  if (toStockNpr.isNegative() && toStockNpr.abs().greaterThan(input.poolValueNpr)) {
    toStockNpr = input.poolValueNpr.negated();
  }
  const toPpvNpr = varianceNpr.minus(toStockNpr);
  return { varianceNpr, toStockNpr, toPpvNpr };
}

export type VarianceComponentKey = 'stock_up' | 'stock_down' | 'ppv_loss' | 'ppv_gain';
export interface VarianceLineInput {
  categoryId: string;
  projectId: string | null;
  toStockNpr: Dec;
  toPpvNpr: Dec;
}
const COMPONENT_ORDER: readonly VarianceComponentKey[] = [
  'stock_up',
  'stock_down',
  'ppv_loss',
  'ppv_gain',
];
interface Group {
  key: VarianceComponentKey;
  categoryId: string;
  projectId: string | null;
  amountNpr: Dec;
}
/** One positive component per (key, category, project); none for zero amounts. */
export function varianceComponents(
  lines: readonly VarianceLineInput[],
  currency: 'NPR' | 'INR' | 'USD',
  fxRate: string,
): PostingComponent[] {
  const groups = new Map<string, Group>();
  const add = (
    key: VarianceComponentKey,
    categoryId: string,
    projectId: string | null,
    amount: Dec,
  ) => {
    if (!amount.greaterThan(0)) return;
    const id = `${key}|${categoryId}|${projectId ?? ''}`;
    const existing = groups.get(id);
    if (existing) existing.amountNpr = existing.amountNpr.plus(amount);
    else groups.set(id, { key, categoryId, projectId, amountNpr: amount });
  };
  for (const line of lines) {
    if (line.toStockNpr.greaterThan(0)) {
      add('stock_up', line.categoryId, line.projectId, line.toStockNpr);
    } else if (line.toStockNpr.isNegative()) {
      add('stock_down', line.categoryId, line.projectId, line.toStockNpr.abs());
    }
    if (line.toPpvNpr.greaterThan(0)) {
      add('ppv_loss', line.categoryId, line.projectId, line.toPpvNpr);
    } else if (line.toPpvNpr.isNegative()) {
      add('ppv_gain', line.categoryId, line.projectId, line.toPpvNpr.abs());
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...groups.values()]
    .sort(
      (a, b) =>
        COMPONENT_ORDER.indexOf(a.key) - COMPONENT_ORDER.indexOf(b.key) ||
        cmp(a.categoryId, b.categoryId) ||
        cmp(a.projectId ?? '', b.projectId ?? ''),
    )
    .map((group) => {
      let amount = group.amountNpr;
      if (currency !== 'NPR') {
        amount = roundMoney(group.amountNpr.div(fxRate));
        if (amount.isZero()) amount = new Dec('0.01');
      }
      return {
        key: group.key,
        amount: amount.toFixed(2),
        amountNpr: group.amountNpr.toFixed(2),
        link: { ownerType: 'catalog_category' as const, ownerId: group.categoryId },
        ...(group.projectId !== null ? { dims: { projectId: group.projectId } } : {}),
      };
    });
}

export interface ActivationLotInput {
  lot: ReceiptLot;
  billedQuantity: Dec;
  inStockQuantity: Dec;
}
export interface ActivationLotSplit {
  billedInStockNpr: Dec; // case 1
  unbilledInStockNpr: Dec; // case 3
  unbilledUsedNpr: Dec; // case 4
}
export function activationLotSplit(input: ActivationLotInput): ActivationLotSplit {
  const n = new Dec(input.lot.netQuantity);
  const b = Dec.min(input.billedQuantity, n);
  const used = n.minus(input.inStockQuantity);
  const usedBilled = Dec.min(used, b);
  const usedUnbilled = used.minus(usedBilled);
  const inStockUnbilled = n.minus(b).minus(usedUnbilled);
  const billedInStockNpr = lotValueOf(input.lot, b).minus(lotValueOf(input.lot, usedBilled));
  const unbilledInStockNpr = lotValueOf(input.lot, b.plus(inStockUnbilled)).minus(
    lotValueOf(input.lot, b),
  );
  const unbilledUsedNpr = lotValueOf(input.lot, n).minus(
    lotValueOf(input.lot, b.plus(inStockUnbilled)),
  );
  return { billedInStockNpr, unbilledInStockNpr, unbilledUsedNpr };
}
/** Gives `onHand` units to lots newest first; returns the in-stock quantity per lot in input order and the rest. */
export function allocateOnHand(
  lots: readonly ReceiptLot[],
  onHand: Dec,
): { inStock: Dec[]; uncovered: Dec } {
  const sizes = lots.map((lot) => new Dec(lot.netQuantity));
  const taken = sizes.map(() => new Dec(0));
  let rest = onHand;
  for (let i = lots.length - 1; i >= 0; i -= 1) {
    const take = Dec.max(0, Dec.min(rest, sizes[i]!));
    taken[i] = take;
    rest = rest.minus(take);
  }
  return { inStock: taken, uncovered: rest };
}
