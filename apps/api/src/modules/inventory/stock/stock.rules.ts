// Pure rules of the stock ledger (P7 unit S22; names/supply/api.md 4.5): signs, keys, serial statuses and the
// mapping of the balance triggers' check errors to 409 stock_insufficient.
import { Dec } from '@bos/money-rules';
import { ConflictException } from '@nestjs/common';

import type { SerialChangeInput } from '../ports/serial-register.port';
import type { StockOutLine } from './stock-ledger.types';

type StockSerialStatusLocal = SerialChangeInput['toStatus'];

export const MOVEMENT_AUDIT_ENTITY = 'stock_movements';
export const BALANCE_AUDIT_ENTITY = 'stock_balances';

/** Serial status after an out movement (names/supply/api.md 4.5, postOut). */
export const OUT_SERIAL_STATUS: Readonly<
  Record<StockOutLine['movementType'], StockSerialStatusLocal>
> = {
  receipt_reversal: 'removed',
  delivery: 'delivered',
  vendor_return: 'returned_to_vendor',
  issue: 'issued',
  adjustment_out: 'scrapped',
};

const SHORT_CONSTRAINTS: ReadonlySet<string> = new Set([
  'stock_balances_quantity_check',
  'stock_balances_reserved_check',
]);

/** The serial status a unit gets when it arrives at a location of this kind. */
export function arrivalStatus(
  kind: 'storage' | 'quarantine' | 'transit',
  fromQuarantine: boolean,
): 'in_stock' | 'quarantine' {
  if (kind === 'quarantine') return 'quarantine';
  if (kind === 'storage') return 'in_stock';
  return fromQuarantine ? 'quarantine' : 'in_stock';
}

/** '-1.5000' for '1.5' and 'out'; '1.5' for 'in'. Uses Dec; never string concatenation on a negative. */
export function signed(value: string, direction: 'in' | 'out'): string {
  const dec = new Dec(value);
  return direction === 'out' ? dec.negated().toString() : dec.toString();
}

/** The idempotency key of one movement as a string, for matching stored rows: nulls written as '-'. */
export function movementKey(m: {
  sourceLineId: string;
  movementType: string;
  locationId: string | null;
  batchId: string | null;
  reversesMovementId: string | null;
}): string {
  return [m.sourceLineId, m.movementType, m.locationId, m.batchId, m.reversesMovementId]
    .map((v) => v ?? '-')
    .join('|');
}

/** True when the error is a 23514 from stock_balances_quantity_check or stock_balances_reserved_check. */
export function isStockShortError(error: unknown): boolean {
  const cause =
    (error as { cause?: { code?: string; constraint?: string } } | null)?.cause ??
    (error as { code?: string; constraint?: string } | null);
  return (
    cause?.code === '23514' &&
    cause.constraint !== undefined &&
    SHORT_CONSTRAINTS.has(cause.constraint)
  );
}

export function stockInsufficient(
  code: string,
  available: string,
  quantity: string,
): ConflictException {
  return new ConflictException({
    code: 'stock_insufficient',
    message: `Not enough stock of ${code} at this location: ${available} available, ${quantity} asked.`,
  });
}
