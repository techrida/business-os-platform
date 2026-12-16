import type { PostingComponent } from '@bos/contracts';
import { Dec } from '@bos/money-rules';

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
  void lot;
  void quantity;
  throw new Error('not implemented');
}
/** Spreads `quantity` units over `lots` (oldest first) starting after `alreadyBilled` units. */
export function fillLots(
  lots: readonly ReceiptLot[],
  alreadyBilled: Dec,
  quantity: Dec,
): { parts: LotPart[]; beyond: Dec } {
  void lots;
  void alreadyBilled;
  void quantity;
  throw new Error('not implemented');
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
  void input;
  throw new Error('not implemented');
}

export type VarianceComponentKey = 'stock_up' | 'stock_down' | 'ppv_loss' | 'ppv_gain';
export interface VarianceLineInput {
  categoryId: string;
  projectId: string | null;
  toStockNpr: Dec;
  toPpvNpr: Dec;
}
/** One positive component per (key, category, project); none for zero amounts. */
export function varianceComponents(
  lines: readonly VarianceLineInput[],
  currency: 'NPR' | 'INR' | 'USD',
  fxRate: string,
): PostingComponent[] {
  void lines;
  void currency;
  void fxRate;
  throw new Error('not implemented');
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
  void input;
  throw new Error('not implemented');
}
/** Gives `onHand` units to lots newest first; returns the in-stock quantity per lot in input order and the rest. */
export function allocateOnHand(
  lots: readonly ReceiptLot[],
  onHand: Dec,
): { inStock: Dec[]; uncovered: Dec } {
  void lots;
  void onHand;
  throw new Error('not implemented');
}
