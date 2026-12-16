import { describe, expect, it } from 'vitest';

import { ITEM_IMPORT_COLUMNS } from '@bos/contracts';

import { StockImportFileError, buildStockRows, readStockCsv } from './stock-import.rules';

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
});
