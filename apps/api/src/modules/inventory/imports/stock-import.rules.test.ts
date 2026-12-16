import { describe, expect, it } from 'vitest';

import { ITEM_IMPORT_COLUMNS } from '@bos/contracts';

import {
  StockImportFileError,
  buildStockRows,
  checkItemRow,
  readStockCsv,
} from './stock-import.rules';
import type { ItemLookups } from './stock-import.rules';

const itemLookups: ItemLookups = {
  units: new Map([['pcs', 'unit-pcs']]),
  categories: new Map([
    ['parts', { id: 'category-parts', active: true }],
    ['retired', { id: 'category-retired', active: false }],
  ]),
  existingCodes: new Set(),
  mayPrice: true,
  mayCost: true,
};

const validItemCells = {
  code: 'CAB-01',
  name: 'Network cable',
  item_type: 'stock',
  tracking: 'none',
  unit: 'pcs',
  category_code: 'parts',
};

describe('stock import CSV files', () => {
  it('reads the header in any order and refuses bad files', () => {
    const reordered = readStockCsv(
      'items',
      'name,code,item_type,unit\nNetwork cable,CAB-01,stock,pcs',
    );
    expect(reordered.records).toEqual([
      {
        line: 2,
        cells: { name: 'Network cable', code: 'CAB-01', item_type: 'stock', unit: 'pcs' },
      },
    ]);

    const standardHeader = ITEM_IMPORT_COLUMNS.join(',');
    const validRow = 'CAB-01,Network cable,stock,none,pcs,,,,,,,,';
    const tooManyRows = [standardHeader, ...Array.from({ length: 2001 }, () => validRow)].join(
      '\n',
    );
    const refusals = [
      {
        name: 'unknown column',
        input: `${standardHeader},unknown\n${validRow},x`,
        message: 'Unknown column "unknown". Use the template\'s columns.',
      },
      {
        name: 'repeated column',
        input: 'code,code,name,item_type,unit\nCAB-01,CAB-02,Cable,stock,pcs',
        message: 'The column "code" appears twice',
      },
      {
        name: 'missing required column',
        input: 'code,name,item_type\nCAB-01,Cable,stock',
        message: 'The column "unit" is missing',
      },
      {
        name: 'header only',
        input: standardHeader,
        message: 'The file has a header but no rows',
      },
      {
        name: 'too many rows',
        input: tooManyRows,
        message: 'The file has more than 2000 rows',
      },
      {
        name: 'control character',
        input: `${standardHeader}\nCAB-01,Network\u0000 cable,stock,none,pcs,,,,,,,,`,
        message: 'The file contains control characters. Re-save it as plain CSV UTF-8.',
      },
    ];

    for (const refusal of refusals) {
      expect(() => readStockCsv('items', refusal.input), refusal.name).toThrow(
        new StockImportFileError(refusal.message),
      );
    }
  });

  it('marks a formula in a text column as an error', () => {
    const [row] = buildStockRows(
      'items',
      [{ line: 2, cells: { code: 'CAB-01', name: '=HYPERLINK("x")' } }],
      (cells) => ({ status: 'valid', issues: [], values: cells }),
    );

    expect(row?.status).toBe('error');
    expect(row?.issues).toEqual([
      {
        column: 'name',
        message: 'name starts with =, +, - or @, which a spreadsheet would run as a formula',
      },
    ]);
  });

  it('validates catalogue item rows, permissions, and duplicate codes', () => {
    const valid = checkItemRow(validItemCells, itemLookups);
    expect(valid).toMatchObject({ status: 'valid', issues: [] });
    expect(valid.values).toMatchObject(validItemCells);

    const duplicate = checkItemRow(validItemCells, {
      ...itemLookups,
      existingCodes: new Set(['cab-01']),
    });
    expect(duplicate).toMatchObject({
      status: 'duplicate',
      issues: [
        {
          column: 'code',
          message: 'An item with this code already exists. It is left as it is.',
        },
      ],
    });

    const rejected = checkItemRow(
      {
        ...validItemCells,
        code: 'C'.repeat(41),
        name: 'N'.repeat(201),
        item_type: 'plant',
        tracking: 'lot',
        unit: 'unknown',
        category_code: 'retired',
        hs_code: '123',
        warranty_months: '241',
        sale_price: '-1',
        sale_currency: 'XYZ',
        standard_cost: '1.001',
        brand: 'B'.repeat(121),
      },
      { ...itemLookups, mayPrice: false, mayCost: false },
    );
    expect(rejected.status).toBe('error');
    expect(rejected.issues).toEqual([
      { column: 'code', message: 'Keep the code to 40 characters or fewer.' },
      { column: 'name', message: 'Keep the name to 200 characters or fewer.' },
      { column: 'item_type', message: 'Use stock, non_stock or service.' },
      { column: 'tracking', message: 'Use none, serial or batch.' },
      { column: 'unit', message: 'No unit with this code.' },
      { column: 'category_code', message: 'That category is retired' },
      { column: 'hs_code', message: 'Enter 4 to 10 digits.' },
      {
        column: 'warranty_months',
        message: 'Enter a whole number of months from 0 to 240.',
      },
      { column: 'sale_price', message: 'Enter an amount with at most 2 decimals.' },
      {
        column: 'sale_price',
        message: 'Your roles do not include setting item prices. Leave sale_price empty.',
      },
      { column: 'sale_currency', message: 'Use a currency code such as NPR.' },
      { column: 'standard_cost', message: 'Enter an amount with at most 2 decimals.' },
      {
        column: 'standard_cost',
        message: 'Your roles do not include item costs. Leave standard_cost empty.',
      },
    ]);
    expect(rejected.values.code).toBe('C'.repeat(40));
    expect(rejected.values.name).toBe('N'.repeat(200));
    expect(rejected.values.brand).toBe('B'.repeat(120));

    expect(checkItemRow({ ...validItemCells, category_code: '' }, itemLookups)).toMatchObject({
      status: 'error',
      issues: [
        {
          column: 'item_type',
          message: 'Choose a category for a stock item.',
        },
      ],
    });
  });
});
