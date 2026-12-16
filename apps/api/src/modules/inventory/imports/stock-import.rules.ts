import type { StockAdjustmentLineBody, StockImportKind, StockImportRow } from '@bos/contracts';

export class StockImportFileError extends Error {}

export const STOCK_IMPORT_AUDIT_ENTITY = 'stock_import_batches';
export const OPENING_STOCK_MAX_LINES = 500;

export interface ReadStockCsv {
  records: { line: number; cells: Record<string, string> }[];
}

/** The file as `kind`'s template: header names from the kind's column list, the required ones present. */
export function readStockCsv(kind: StockImportKind, input: string): ReadStockCsv {
  void kind;
  void input;
  throw new Error('not implemented');
}

/** Lookups the service loads before checking (all keys lower-cased). */
export interface ItemLookups {
  units: ReadonlyMap<string, string>;
  categories: ReadonlyMap<string, { id: string; active: boolean }>;
  existingCodes: ReadonlySet<string>;
  mayPrice: boolean;
  mayCost: boolean;
}

export interface CheckedItem {
  status: 'valid' | 'duplicate' | 'error';
  issues: { column: string; message: string }[];
  values: Record<string, string>;
}

export function checkItemRow(cells: Record<string, string>, lookups: ItemLookups): CheckedItem {
  void cells;
  void lookups;
  throw new Error('not implemented');
}

export interface OpeningLookups {
  items: ReadonlyMap<
    string,
    {
      id: string;
      itemType: 'stock' | 'non_stock' | 'service';
      tracking: 'none' | 'serial' | 'batch';
      active: boolean;
    }
  >;
  locations: ReadonlyMap<
    string,
    { id: string; kind: 'storage' | 'quarantine' | 'transit'; active: boolean }
  >;
  liveSerials: ReadonlySet<string>;
}

export function checkOpeningRow(
  cells: Record<string, string>,
  lookups: OpeningLookups,
): CheckedItem {
  void cells;
  void lookups;
  throw new Error('not implemented');
}

export function markRepeats(
  kind: StockImportKind,
  rows: StockImportRow[],
  lookups: { items?: OpeningLookups['items'] },
): StockImportRow[] {
  void kind;
  void rows;
  void lookups;
  throw new Error('not implemented');
}

export function buildStockRows(
  kind: StockImportKind,
  records: ReadStockCsv['records'],
  check: (cells: Record<string, string>) => CheckedItem,
): StockImportRow[] {
  void kind;
  void records;
  void check;
  throw new Error('not implemented');
}

export function countStockStatuses(rows: readonly StockImportRow[]): {
  rowCount: number;
  validCount: number;
  createdCount: number;
  duplicateCount: number;
  errorCount: number;
} {
  void rows;
  throw new Error('not implemented');
}

/** Groups valid opening stock rows into adjustment lines. */
export function groupOpeningLines(
  rows: readonly StockImportRow[],
  lookups: OpeningLookups,
): StockAdjustmentLineBody[] {
  void rows;
  void lookups;
  throw new Error('not implemented');
}
