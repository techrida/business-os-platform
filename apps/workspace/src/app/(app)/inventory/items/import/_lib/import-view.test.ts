import {
  ITEM_IMPORT_COLUMNS,
  OPENING_STOCK_IMPORT_COLUMNS,
  STOCK_IMPORT_STATUSES,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { ROW_STATUS_LABEL, STOCK_IMPORT_STATUS_LABEL, STOCK_IMPORT_TEMPLATES } from './import-view';

describe('stock import view model', () => {
  it('labels the statuses and builds templates with the contract columns', () => {
    expect(STOCK_IMPORT_STATUS_LABEL).toEqual({
      previewed: 'Checked',
      committed: 'Imported',
      discarded: 'Discarded',
    });
    expect(Object.keys(STOCK_IMPORT_STATUS_LABEL)).toEqual([...STOCK_IMPORT_STATUSES]);
    expect(ROW_STATUS_LABEL).toEqual({
      valid: 'Ready to import',
      created: 'Created',
      duplicate: 'Already exists',
      error: 'Needs fixing',
    });
    expect(STOCK_IMPORT_TEMPLATES.items.csv.split('\n')[0]).toBe(ITEM_IMPORT_COLUMNS.join(','));
    expect(STOCK_IMPORT_TEMPLATES.items.fileName).toBe('items-template.csv');
    expect(STOCK_IMPORT_TEMPLATES.opening_stock.csv.split('\n')[0]).toBe(
      OPENING_STOCK_IMPORT_COLUMNS.join(','),
    );
    expect(STOCK_IMPORT_TEMPLATES.opening_stock.fileName).toBe('opening-stock-template.csv');
    expect(STOCK_IMPORT_TEMPLATES.opening_stock.csv).toContain(
      'CAB-01,MAIN,,,,10,300.00,billed_before_books',
    );
    expect(STOCK_IMPORT_TEMPLATES.opening_stock.csv).toContain(
      'PHN-01,MAIN,,,SN-0001,,25000.00,unbilled',
    );
  });
});
