// Rules and refusals of the serial register (P7 unit S24; names/supply/api.md 4.3).
import type { StockSerialStatus } from '@bos/contracts';
import { ConflictException, UnprocessableEntityException } from '@nestjs/common';

export const SERIAL_AUDIT_ENTITY = 'stock_serials';
/** Statuses a unit may re-enter from through `enter` (names/supply/api.md 4.3). */
export const REOPEN_STATUSES: readonly StockSerialStatus[] = ['removed', 'returned_to_vendor'];
/** Statuses that hold a place (location and warehouse set). */
export const PLACED_STATUSES: readonly StockSerialStatus[] = ['in_stock', 'reserved', 'quarantine'];
export const STATUS_WORDS: Readonly<Record<StockSerialStatus, string>> = {
  in_stock: 'In stock',
  reserved: 'Reserved',
  delivered: 'Delivered',
  issued: 'Issued',
  quarantine: 'Quarantine',
  scrapped: 'Scrapped',
  returned_to_vendor: 'Returned to vendor',
  removed: 'Removed',
};

/** Trims, then finds a number given twice (ignoring case); null when none. */
export function firstRepeat(serialNos: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const raw of serialNos) {
    const trimmed = raw.trim();
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return trimmed;
    seen.add(key);
  }
  return null;
}

export function serialNotAvailable(message: string): ConflictException {
  return new ConflictException({ code: 'serial_not_available', message });
}

export function serialDuplicate(message: string): UnprocessableEntityException {
  return new UnprocessableEntityException({ code: 'serial_duplicate', message });
}

/** Advisory lock text of one item's serial units: `stock_serial:<tenantId>:<organizationId>:<itemId>` (ids lower-case). */
export function serialItemLockKey(
  scope: { tenantId: string; organizationId: string },
  itemId: string,
): string {
  return `stock_serial:${scope.tenantId}:${scope.organizationId}:${itemId.toLowerCase()}`;
}
