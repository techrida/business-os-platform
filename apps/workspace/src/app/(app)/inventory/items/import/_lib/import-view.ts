import {
  ITEM_IMPORT_COLUMNS,
  OPENING_STOCK_IMPORT_COLUMNS,
  type StockImportKind,
  type StockImportRowStatus,
  type StockImportStatus,
} from '@bos/contracts';

export const IMPORT_PATH = '/inventory/items/import';

export const STOCK_IMPORT_STATUS_LABEL: Record<StockImportStatus, string> = {
  previewed: 'Checked',
  committed: 'Imported',
  discarded: 'Discarded',
};

export const ROW_STATUS_LABEL: Record<StockImportRowStatus, string> = {
  valid: 'Ready to import',
  created: 'Created',
  duplicate: 'Already exists',
  error: 'Needs fixing',
};

export const STOCK_IMPORT_TEMPLATES: Record<StockImportKind, { fileName: string; csv: string }> = {
  items: {
    fileName: 'items-template.csv',
    csv: [
      ITEM_IMPORT_COLUMNS.join(','),
      'CAB-01,Network cable 2 m,stock,none,pcs,HW,,,,,450.00,NPR,',
    ].join('\n'),
  },
  opening_stock: {
    fileName: 'opening-stock-template.csv',
    csv: [
      OPENING_STOCK_IMPORT_COLUMNS.join(','),
      'CAB-01,MAIN,,,,10,300.00,billed_before_books',
      'PHN-01,MAIN,,,SN-0001,,25000.00,unbilled',
    ].join('\n'),
  },
};

export function importHref(kind: StockImportKind, batchId?: string): string {
  return `${IMPORT_PATH}?${new URLSearchParams({ kind, ...(batchId ? { batch: batchId } : {}) })}`;
}
