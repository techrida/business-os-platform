import { describe, expect, it } from 'vitest';

import { ITEM_IMPORT_COLUMNS } from '@bos/contracts';
import type { StockImportRow } from '@bos/contracts';

import {
  StockImportFileError,
  buildStockRows,
  checkItemRow,
  checkOpeningRow,
  countStockStatuses,
  groupOpeningLines,
  markRepeats,
  readStockCsv,
} from './stock-import.rules';
import type { ItemLookups, OpeningLookups } from './stock-import.rules';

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

const openingLookups: OpeningLookups = {
  items: new Map([
    ['cab-01', { id: 'item-cab', itemType: 'stock', tracking: 'none', active: true }],
    ['ser-01', { id: 'item-serial', itemType: 'stock', tracking: 'serial', active: true }],
    ['bat-01', { id: 'item-batch', itemType: 'stock', tracking: 'batch', active: true }],
    ['retired', { id: 'item-retired', itemType: 'stock', tracking: 'none', active: false }],
    ['service', { id: 'item-service', itemType: 'service', tracking: 'none', active: true }],
  ]),
  locations: new Map([
    ['main', { id: 'location-main', kind: 'storage', active: true }],
    ['quarantine', { id: 'location-quarantine', kind: 'quarantine', active: true }],
    ['retired', { id: 'location-retired', kind: 'storage', active: false }],
  ]),
  liveSerials: new Set(['item-serial:sn-used']),
};

const stockRow = (
  line: number,
  status: StockImportRow['status'],
  values: Record<string, string>,
  issues: StockImportRow['issues'] = [],
): StockImportRow => ({ line, status, issues, values, recordId: null });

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

  it('validates opening stock rows, tracking fields, values, and live serials', () => {
    const valid = checkOpeningRow(
      {
        item_code: 'CAB-01',
        location_code: 'MAIN',
        quantity: '2.5000',
        unit_value_npr: '300.00',
      },
      openingLookups,
    );
    expect(valid).toMatchObject({ status: 'valid', issues: [] });

    const invalidCases = [
      {
        cells: { item_code: 'missing', location_code: 'main', quantity: '1', unit_value_npr: '0' },
        issues: [{ column: 'item_code', message: 'No item with this code.' }],
      },
      {
        cells: { item_code: 'retired', location_code: 'main', quantity: '1', unit_value_npr: '0' },
        issues: [{ column: 'item_code', message: 'This item is retired' }],
      },
      {
        cells: { item_code: 'service', location_code: 'main', quantity: '1', unit_value_npr: '0' },
        issues: [{ column: 'item_code', message: 'Only stock items have stock.' }],
      },
      {
        cells: {
          item_code: 'cab-01',
          location_code: 'missing',
          quantity: '1',
          unit_value_npr: '0',
        },
        issues: [
          {
            column: 'location_code',
            message: 'No location with this code in the chosen warehouse.',
          },
        ],
      },
      {
        cells: {
          item_code: 'cab-01',
          location_code: 'quarantine',
          quantity: '1',
          unit_value_npr: '0',
        },
        issues: [
          { column: 'location_code', message: 'Opening stock goes into a storage location.' },
        ],
      },
      {
        cells: { item_code: 'bat-01', location_code: 'main', quantity: '1', unit_value_npr: '0' },
        issues: [{ column: 'batch_no', message: 'Enter the batch number.' }],
      },
      {
        cells: {
          item_code: 'cab-01',
          location_code: 'main',
          batch_no: 'LOT-1',
          quantity: '1',
          unit_value_npr: '0',
        },
        issues: [{ column: 'batch_no', message: 'This item has no batches.' }],
      },
      {
        cells: {
          item_code: 'bat-01',
          location_code: 'main',
          batch_no: 'LOT-1',
          expiry_on: '2026-13-40',
          quantity: '1',
          unit_value_npr: '0',
        },
        issues: [{ column: 'expiry_on', message: 'Enter the date as YYYY-MM-DD.' }],
      },
      {
        cells: { item_code: 'ser-01', location_code: 'main', quantity: '2', unit_value_npr: '0' },
        issues: [
          { column: 'serial_no', message: 'Enter the serial number.' },
          {
            column: 'quantity',
            message: 'A serial item has one row per unit: leave quantity empty or enter 1.',
          },
        ],
      },
      {
        cells: {
          item_code: 'cab-01',
          location_code: 'main',
          serial_no: 'SN-1',
          quantity: '1',
          unit_value_npr: '0',
        },
        issues: [{ column: 'serial_no', message: 'This item has no serial numbers.' }],
      },
      {
        cells: {
          item_code: 'cab-01',
          location_code: 'main',
          quantity: '1.12345',
          unit_value_npr: '0',
        },
        issues: [
          {
            column: 'quantity',
            message: 'Enter a quantity above 0 with at most 4 decimals.',
          },
        ],
      },
      {
        cells: { item_code: 'cab-01', location_code: 'main', quantity: '1', unit_value_npr: '-1' },
        issues: [
          {
            column: 'unit_value_npr',
            message: 'Enter the unit value in NPR with at most 2 decimals.',
          },
        ],
      },
      {
        cells: {
          item_code: 'cab-01',
          location_code: 'main',
          quantity: '1',
          unit_value_npr: '0',
          opening_case: 'billed_expensed',
        },
        issues: [
          {
            column: 'opening_case',
            message: 'Enter this case on the adjustment form: it needs an expense account',
          },
        ],
      },
    ];

    for (const testCase of invalidCases) {
      expect(
        checkOpeningRow(testCase.cells, openingLookups),
        testCase.cells.item_code,
      ).toMatchObject({
        status: 'error',
        issues: testCase.issues,
      });
    }

    expect(
      checkOpeningRow(
        {
          item_code: 'ser-01',
          location_code: 'main',
          serial_no: 'SN-USED',
          unit_value_npr: '10.00',
        },
        openingLookups,
      ),
    ).toMatchObject({
      status: 'duplicate',
      issues: [{ column: 'serial_no', message: 'This serial number is already in stock records.' }],
    });
  });

  it('builds rows and guards text cells from spreadsheet formulas', () => {
    const built = buildStockRows(
      'items',
      [
        { line: 4, cells: { code: 'CAB-01', name: 'Network cable' } },
        { line: 5, cells: { code: 'CAB-02', name: '=SUM(1,2)' } },
        { line: 6, cells: { code: 'CAB-03', name: 'Cable', standard_cost: '-2' } },
      ],
      (cells) => ({ status: 'valid', issues: [], values: cells }),
    );
    expect(built).toMatchObject([
      { line: 4, status: 'valid', recordId: null },
      {
        line: 5,
        status: 'error',
        issues: [
          {
            column: 'name',
            message: 'name starts with =, +, - or @, which a spreadsheet would run as a formula',
          },
        ],
        recordId: null,
      },
      { line: 6, status: 'valid', recordId: null },
    ]);
  });

  it('marks repeated item codes and serial numbers while leaving other rows alone', () => {
    const itemRows = markRepeats(
      'items',
      [
        stockRow(2, 'valid', { code: 'CAB-01' }),
        stockRow(3, 'valid', { code: 'cab-01' }),
        stockRow(4, 'valid', { code: 'CAB-02' }),
        stockRow(5, 'duplicate', { code: 'CAB-01' }),
      ],
      {},
    );
    expect(itemRows).toMatchObject([
      { line: 2, status: 'valid' },
      {
        line: 3,
        status: 'duplicate',
        issues: [{ column: 'code', message: 'The same code is on line 2.' }],
      },
      { line: 4, status: 'valid' },
      { line: 5, status: 'duplicate', issues: [] },
    ]);

    const openingRows = markRepeats(
      'opening_stock',
      [
        stockRow(2, 'valid', { item_code: 'SER-01', serial_no: 'SN-1' }),
        stockRow(3, 'valid', { item_code: 'ser-01', serial_no: 'sn-1' }),
        stockRow(4, 'valid', { item_code: 'SER-01', serial_no: 'SN-2' }),
        stockRow(5, 'valid', { item_code: 'CAB-01', quantity: '1' }),
      ],
      { items: openingLookups.items },
    );
    expect(openingRows).toMatchObject([
      { line: 2, status: 'valid' },
      {
        line: 3,
        status: 'duplicate',
        issues: [{ column: 'serial_no', message: 'The same serial number is on line 2.' }],
      },
      { line: 4, status: 'valid' },
      { line: 5, status: 'valid' },
    ]);
  });

  it('counts every stock import row status', () => {
    expect(
      countStockStatuses([
        stockRow(2, 'valid', { code: 'CAB-01' }),
        stockRow(3, 'valid', { code: 'CAB-02' }),
        stockRow(4, 'duplicate', { code: 'CAB-01' }),
        stockRow(5, 'duplicate', { code: 'CAB-03' }),
        stockRow(6, 'created', { code: 'CAB-03' }),
        stockRow(7, 'error', { code: '' }),
      ]),
    ).toEqual({ rowCount: 6, validCount: 2, createdCount: 1, duplicateCount: 2, errorCount: 1 });
  });

  it('groups valid opening rows into exact adjustment lines in first-seen order', () => {
    const rows = [
      stockRow(2, 'valid', {
        item_code: 'CAB-01',
        location_code: 'MAIN',
        quantity: '1.25',
        unit_value_npr: '300',
      }),
      stockRow(3, 'valid', {
        item_code: 'CAB-01',
        location_code: 'MAIN',
        quantity: '2.75',
        unit_value_npr: '300.00',
        opening_case: 'billed_before_books',
      }),
      stockRow(4, 'valid', {
        item_code: 'CAB-01',
        location_code: 'MAIN-2',
        quantity: '1',
        unit_value_npr: '300',
        opening_case: 'unbilled',
      }),
      stockRow(5, 'valid', {
        item_code: 'BAT-01',
        location_code: 'MAIN',
        batch_no: 'LOT-A',
        expiry_on: '2027-02-03',
        quantity: '2',
        unit_value_npr: '50',
      }),
      stockRow(6, 'valid', {
        item_code: 'SER-01',
        location_code: 'MAIN',
        serial_no: 'SN-1',
        unit_value_npr: '10',
      }),
      stockRow(7, 'valid', {
        item_code: 'SER-01',
        location_code: 'MAIN',
        serial_no: 'SN-2',
        unit_value_npr: '10.00',
      }),
      stockRow(8, 'error', {
        item_code: 'CAB-01',
        location_code: 'MAIN',
        quantity: '100',
        unit_value_npr: '10',
      }),
    ];
    const lookups: OpeningLookups = {
      ...openingLookups,
      locations: new Map([
        ...openingLookups.locations,
        ['main-2', { id: 'location-main-2', kind: 'storage', active: true }],
      ]),
    };

    expect(groupOpeningLines(rows, lookups)).toEqual([
      {
        itemId: 'item-cab',
        locationId: 'location-main',
        quantityDelta: '4.0000',
        unitValueNpr: '300.00',
        openingCase: 'billed_before_books',
      },
      {
        itemId: 'item-cab',
        locationId: 'location-main-2',
        quantityDelta: '1.0000',
        unitValueNpr: '300.00',
        openingCase: 'unbilled',
      },
      {
        itemId: 'item-batch',
        locationId: 'location-main',
        batchNo: 'LOT-A',
        expiryOn: '2027-02-03',
        quantityDelta: '2.0000',
        unitValueNpr: '50.00',
        openingCase: 'billed_before_books',
      },
      {
        itemId: 'item-serial',
        locationId: 'location-main',
        quantityDelta: '2.0000',
        unitValueNpr: '10.00',
        openingCase: 'billed_before_books',
        serialNos: ['SN-1', 'SN-2'],
      },
    ]);
  });
});
