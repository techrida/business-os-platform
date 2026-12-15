import { openingItemImports } from '@bos/db';
import type { OpeningItemImportDto, OpeningItemRow } from '@bos/contracts';
import type { Dec } from '@bos/money-rules';

export interface OpeningParty {
  id: string;
  kind: 'customer' | 'vendor';
}

export type OpeningItemImportRow = typeof openingItemImports.$inferSelect;

export function openingRowKey(row: {
  side: string;
  partyId: string | null;
  documentNumber: string;
}): string {
  throw new Error('not implemented');
}

export function checkOpeningRows(
  records: readonly string[][],
  ctx: {
    booksStartDate: string;
    parties: ReadonlyMap<string, OpeningParty>;
    committedKeys: ReadonlySet<string>;
    newId: () => string;
  },
): OpeningItemRow[] {
  throw new Error('not implemented');
}

export function countOpeningRows(rows: readonly OpeningItemRow[]): {
  rowCount: number;
  validCount: number;
  errorCount: number;
} {
  throw new Error('not implemented');
}

export function isExpired(createdAt: Date, now: Date): boolean {
  throw new Error('not implemented');
}

export function openAtStart(amount: string, allocatedBefore: string): Dec {
  throw new Error('not implemented');
}

export function openAtStartNpr(
  item: { amount: string; currency: 'NPR' | 'INR' | 'USD'; fxRate: string },
  allocatedBefore: string,
): Dec {
  throw new Error('not implemented');
}

export function openingCarryKey(
  side: 'receivable' | 'payable',
  direction: 'debit' | 'credit',
):
  'opening_receivable' | 'opening_customer_advance' | 'opening_payable' | 'opening_vendor_advance' {
  throw new Error('not implemented');
}

export function openingImportDto(row: OpeningItemImportRow): OpeningItemImportDto {
  throw new Error('not implemented');
}

export type { OpeningItemRow };
