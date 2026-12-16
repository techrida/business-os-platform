import {
  CurrencySchema,
  ITEM_IMPORT_COLUMNS,
  ITEM_IMPORT_REQUIRED,
  OPENING_STOCK_IMPORT_COLUMNS,
  OPENING_STOCK_IMPORT_REQUIRED,
  STOCK_IMPORT_MAX_ROWS,
  type StockAdjustmentLineBody,
  type StockImportKind,
  type StockImportRow,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';

import { checkItemShape } from '../../catalogue/catalogue.rules';
import {
  PartyImportFileError,
  clip,
  parseCsv,
  startsLikeFormula,
} from '../../party-imports/party-import.rules';

export class StockImportFileError extends Error {}

export const STOCK_IMPORT_AUDIT_ENTITY = 'stock_import_batches';
export const OPENING_STOCK_MAX_LINES = 500;

export interface ReadStockCsv {
  records: { line: number; cells: Record<string, string> }[];
}

/** The file as `kind`'s template: header names from the kind's column list, the required ones present. */
export function readStockCsv(kind: StockImportKind, input: string): ReadStockCsv {
  // NUL and other control characters cannot be stored in a row; refuse the whole upload.
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(input)) {
    throw new StockImportFileError(
      'The file contains control characters. Re-save it as plain CSV UTF-8.',
    );
  }

  let table: string[][];
  try {
    table = parseCsv(input);
  } catch (error) {
    if (error instanceof PartyImportFileError) throw new StockImportFileError(error.message);
    throw error;
  }

  const header = table[0];
  if (header === undefined) throw new StockImportFileError('The file is empty');

  const names = header.map((name) => name.trim().toLowerCase());
  const expected: readonly string[] =
    kind === 'items' ? ITEM_IMPORT_COLUMNS : OPENING_STOCK_IMPORT_COLUMNS;
  const required: readonly string[] =
    kind === 'items' ? ITEM_IMPORT_REQUIRED : OPENING_STOCK_IMPORT_REQUIRED;
  const unknown = names.filter((name) => !expected.includes(name));
  if (unknown.length > 0) {
    throw new StockImportFileError(
      `Unknown column ${unknown.map((name) => `"${name.slice(0, 40)}"`).join(', ')}. Use the template's columns.`,
    );
  }

  const repeated = names.filter((name, index) => names.indexOf(name) !== index);
  if (repeated.length > 0) {
    throw new StockImportFileError(`The column "${repeated[0]}" appears twice`);
  }

  const missing = required.filter((column) => !names.includes(column));
  if (missing.length > 0) {
    throw new StockImportFileError(
      `The column ${missing.map((column) => `"${column}"`).join(', ')} is missing`,
    );
  }

  const dataRows = table.slice(1);
  if (dataRows.length === 0) throw new StockImportFileError('The file has a header but no rows');
  if (dataRows.length > STOCK_IMPORT_MAX_ROWS) {
    throw new StockImportFileError(`The file has more than ${STOCK_IMPORT_MAX_ROWS} rows`);
  }

  const records = dataRows.map((row, index) => {
    if (row.length > names.length) {
      throw new StockImportFileError(`Line ${index + 2} has more fields than the header`);
    }
    const cells: Record<string, string> = {};
    names.forEach((name, column) => {
      cells[name] = (row[column] ?? '').normalize('NFC').trim();
    });
    return { line: index + 2, cells };
  });

  return { records };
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
  const limits: Record<string, number> = { code: 40, name: 200, brand: 120, model: 120 };
  const values = Object.fromEntries(
    Object.entries(cells).map(([column, cell]) => [column, clip(cell, limits[column] ?? 40)]),
  );
  const issues: CheckedItem['issues'] = [];
  const value = (column: string) => cells[column]?.trim() ?? '';
  const addIssue = (column: string, message: string) => issues.push({ column, message });

  const code = value('code');
  if (!code) addIssue('code', 'Enter a code.');
  else if (code.length > 40) addIssue('code', 'Keep the code to 40 characters or fewer.');

  const name = value('name');
  if (!name) addIssue('name', 'Enter a name.');
  else if (name.length > 200) addIssue('name', 'Keep the name to 200 characters or fewer.');

  const itemTypeText = value('item_type').toLowerCase();
  const itemType = ['stock', 'non_stock', 'service'].includes(itemTypeText)
    ? (itemTypeText as 'stock' | 'non_stock' | 'service')
    : null;
  if (itemType === null) addIssue('item_type', 'Use stock, non_stock or service.');

  const trackingText = (value('tracking') || 'none').toLowerCase();
  const tracking = ['none', 'serial', 'batch'].includes(trackingText)
    ? (trackingText as 'none' | 'serial' | 'batch')
    : null;
  if (tracking === null) addIssue('tracking', 'Use none, serial or batch.');

  const unitCode = value('unit').toLowerCase();
  if (!lookups.units.has(unitCode)) addIssue('unit', 'No unit with this code.');

  const categoryCode = value('category_code').toLowerCase();
  const category = categoryCode ? lookups.categories.get(categoryCode) : undefined;
  if (categoryCode && category === undefined) {
    addIssue('category_code', 'No category with this code.');
  } else if (category && !category.active) {
    addIssue('category_code', 'That category is retired');
  }

  const hsCode = value('hs_code');
  if (hsCode && !/^\d{4,10}$/.test(hsCode)) addIssue('hs_code', 'Enter 4 to 10 digits.');

  const warrantyMonths = value('warranty_months');
  if (
    warrantyMonths &&
    (!/^\d+$/.test(warrantyMonths) || Number(warrantyMonths) < 0 || Number(warrantyMonths) > 240)
  ) {
    addIssue('warranty_months', 'Enter a whole number of months from 0 to 240.');
  }

  const salePrice = value('sale_price');
  if (salePrice) {
    if (!isDecimalWithScale(salePrice, 2)) {
      addIssue('sale_price', 'Enter an amount with at most 2 decimals.');
    }
    if (!lookups.mayPrice) {
      addIssue(
        'sale_price',
        'Your roles do not include setting item prices. Leave sale_price empty.',
      );
    }
  }

  const saleCurrency = (value('sale_currency') || 'NPR').toUpperCase();
  if (!CurrencySchema.safeParse(saleCurrency).success) {
    addIssue('sale_currency', 'Use a currency code such as NPR.');
  }
  if (value('sale_currency') && !salePrice) {
    addIssue('sale_currency', 'Enter sale_price or leave sale_currency empty.');
  }

  const standardCost = value('standard_cost');
  if (standardCost) {
    if (!isDecimalWithScale(standardCost, 2)) {
      addIssue('standard_cost', 'Enter an amount with at most 2 decimals.');
    }
    if (!lookups.mayCost) {
      addIssue('standard_cost', 'Your roles do not include item costs. Leave standard_cost empty.');
    }
  }

  if (issues.length === 0 && itemType !== null && tracking !== null) {
    const shapeMessage = checkItemShape({
      itemType,
      tracking,
      hsCode: hsCode || null,
      categoryId: category?.id ?? null,
      standardCost: standardCost || null,
    });
    if (shapeMessage) addIssue('item_type', shapeMessage);
  }

  if (issues.length > 0) return { status: 'error', issues, values };
  if (lookups.existingCodes.has(code.toLowerCase())) {
    return {
      status: 'duplicate',
      issues: [
        {
          column: 'code',
          message: 'An item with this code already exists. It is left as it is.',
        },
      ],
      values,
    };
  }
  return { status: 'valid', issues, values };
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
  const values = Object.fromEntries(
    Object.entries(cells).map(([column, cell]) => [column, clip(cell, 100)]),
  );
  const issues: CheckedItem['issues'] = [];
  const value = (column: string) => cells[column]?.trim() ?? '';
  const addIssue = (column: string, message: string) => issues.push({ column, message });

  const itemCode = value('item_code').toLowerCase();
  const item = lookups.items.get(itemCode);
  if (!item) addIssue('item_code', 'No item with this code.');
  else {
    if (!item.active) addIssue('item_code', 'This item is retired');
    if (item.itemType !== 'stock') addIssue('item_code', 'Only stock items have stock.');
  }

  const locationCode = value('location_code').toLowerCase();
  const location = lookups.locations.get(locationCode);
  if (!location) {
    addIssue('location_code', 'No location with this code in the chosen warehouse.');
  } else if (!location.active || location.kind !== 'storage') {
    addIssue('location_code', 'Opening stock goes into a storage location.');
  }

  const batchNo = value('batch_no');
  const expiryOn = value('expiry_on');
  if (item?.tracking === 'batch') {
    if (!batchNo) addIssue('batch_no', 'Enter the batch number.');
  } else if (item && (batchNo || expiryOn)) {
    addIssue('batch_no', 'This item has no batches.');
  }
  if (expiryOn && !isCalendarDate(expiryOn)) {
    addIssue('expiry_on', 'Enter the date as YYYY-MM-DD.');
  }

  const serialNo = value('serial_no');
  const quantity = value('quantity');
  if (item?.tracking === 'serial') {
    if (!serialNo) addIssue('serial_no', 'Enter the serial number.');
    if (quantity && !isDecimalOne(quantity)) {
      addIssue('quantity', 'A serial item has one row per unit: leave quantity empty or enter 1.');
    }
  } else if (item) {
    if (serialNo) addIssue('serial_no', 'This item has no serial numbers.');
    if (!isDecimalWithScale(quantity, 4) || !new Dec(quantity || '0').gt(0)) {
      addIssue('quantity', 'Enter a quantity above 0 with at most 4 decimals.');
    }
  }

  const unitValueNpr = value('unit_value_npr');
  if (!isDecimalWithScale(unitValueNpr, 2)) {
    addIssue('unit_value_npr', 'Enter the unit value in NPR with at most 2 decimals.');
  }

  const openingCase = (value('opening_case') || 'billed_before_books').toLowerCase();
  if (openingCase === 'billed_expensed' || openingCase === 'unbilled_used') {
    addIssue('opening_case', 'Enter this case on the adjustment form: it needs an expense account');
  } else if (openingCase !== 'billed_before_books' && openingCase !== 'unbilled') {
    addIssue('opening_case', 'Use billed_before_books or unbilled.');
  }

  if (issues.length > 0) return { status: 'error', issues, values };
  if (
    item?.tracking === 'serial' &&
    lookups.liveSerials.has(`${item.id}:${serialNo.toLowerCase()}`)
  ) {
    return {
      status: 'duplicate',
      issues: [{ column: 'serial_no', message: 'This serial number is already in stock records.' }],
      values,
    };
  }
  return { status: 'valid', issues, values };
}

export function markRepeats(
  kind: StockImportKind,
  rows: StockImportRow[],
  lookups: { items?: OpeningLookups['items'] },
): StockImportRow[] {
  const firstLines = new Map<string, number>();
  const keyFor = (
    row: StockImportRow,
  ): { key: string; column: 'code' | 'serial_no'; label: string } | null => {
    if (kind === 'items') {
      const code = row.values.code?.trim().toLowerCase() ?? '';
      return code ? { key: code, column: 'code', label: 'code' } : null;
    }

    const itemCode = row.values.item_code?.trim().toLowerCase() ?? '';
    const serialNo = row.values.serial_no?.trim().toLowerCase() ?? '';
    if (!itemCode || !serialNo) return null;
    if (lookups.items !== undefined && lookups.items.get(itemCode)?.tracking !== 'serial') {
      return null;
    }
    return { key: `${itemCode}:${serialNo}`, column: 'serial_no', label: 'serial number' };
  };

  return rows.map((row): StockImportRow => {
    if (row.status !== 'valid') return row;
    const duplicate = keyFor(row);
    if (!duplicate) return row;
    const firstLine = firstLines.get(duplicate.key);
    if (firstLine === undefined) {
      firstLines.set(duplicate.key, row.line);
      return row;
    }
    return {
      ...row,
      status: 'duplicate',
      issues: [
        ...row.issues,
        {
          column: duplicate.column,
          message: `The same ${duplicate.label} is on line ${firstLine}.`,
        },
      ],
    };
  });
}

export function buildStockRows(
  kind: StockImportKind,
  records: ReadStockCsv['records'],
  check: (cells: Record<string, string>) => CheckedItem,
): StockImportRow[] {
  void kind;
  const formulaExempt = new Set(['quantity', 'unit_value_npr', 'sale_price', 'standard_cost']);
  return records.map(({ line, cells }) => {
    const checked = check(cells);
    const formulaIssues = Object.entries(cells)
      .filter(
        ([column, cell]) => cell !== '' && !formulaExempt.has(column) && startsLikeFormula(cell),
      )
      .map(([column]) => ({
        column,
        message: `${column.replaceAll('_', ' ')} starts with =, +, - or @, which a spreadsheet would run as a formula`,
      }));
    return {
      line,
      status: formulaIssues.length > 0 ? 'error' : checked.status,
      issues: [...checked.issues, ...formulaIssues],
      values: checked.values,
      recordId: null,
    };
  });
}

export function countStockStatuses(rows: readonly StockImportRow[]): {
  rowCount: number;
  validCount: number;
  createdCount: number;
  duplicateCount: number;
  errorCount: number;
} {
  return {
    rowCount: rows.length,
    validCount: rows.filter((row) => row.status === 'valid').length,
    createdCount: rows.filter((row) => row.status === 'created').length,
    duplicateCount: rows.filter((row) => row.status === 'duplicate').length,
    errorCount: rows.filter((row) => row.status === 'error').length,
  };
}

/** Groups valid opening stock rows into adjustment lines. */
export function groupOpeningLines(
  rows: readonly StockImportRow[],
  lookups: OpeningLookups,
): StockAdjustmentLineBody[] {
  interface OpeningGroup {
    itemId: string;
    locationId: string;
    batchNo: string | null;
    expiryOn: string | null;
    openingCase: 'billed_before_books' | 'unbilled';
    unitValueNpr: string;
    quantity: Dec;
    serialNos: string[] | null;
  }

  const groups = new Map<string, OpeningGroup>();
  for (const row of rows) {
    if (row.status !== 'valid') continue;
    const itemCode = row.values.item_code?.trim().toLowerCase() ?? '';
    const locationCode = row.values.location_code?.trim().toLowerCase() ?? '';
    const item = lookups.items.get(itemCode);
    const location = lookups.locations.get(locationCode);
    if (!item || !location) throw new Error('A valid opening row has no item or location lookup.');

    const batchNo = row.values.batch_no?.trim() || null;
    const expiryOn = row.values.expiry_on?.trim() || null;
    const openingCase = (row.values.opening_case?.trim().toLowerCase() || 'billed_before_books') as
      'billed_before_books' | 'unbilled';
    const unitValueNpr = new Dec(row.values.unit_value_npr!).toFixed(2);
    const key = [
      item.id,
      location.id,
      batchNo?.toLowerCase() ?? '',
      expiryOn ?? '',
      openingCase,
      unitValueNpr,
    ].join('|');

    let group = groups.get(key);
    if (!group) {
      group = {
        itemId: item.id,
        locationId: location.id,
        batchNo,
        expiryOn,
        openingCase,
        unitValueNpr,
        quantity: new Dec(0),
        serialNos: item.tracking === 'serial' ? [] : null,
      };
      groups.set(key, group);
    }

    if (item.tracking === 'serial') {
      group.serialNos?.push(row.values.serial_no!.trim());
      group.quantity = group.quantity.plus(1);
    } else {
      group.quantity = group.quantity.plus(new Dec(row.values.quantity!));
    }
  }

  return [...groups.values()].map((group) => ({
    itemId: group.itemId,
    locationId: group.locationId,
    ...(group.batchNo
      ? { batchNo: group.batchNo, ...(group.expiryOn ? { expiryOn: group.expiryOn } : {}) }
      : {}),
    quantityDelta: group.quantity.toFixed(4),
    unitValueNpr: group.unitValueNpr,
    openingCase: group.openingCase,
    ...(group.serialNos ? { serialNos: group.serialNos } : {}),
  }));
}

function isDecimalWithScale(value: string, scale: number): boolean {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return false;
  const decimalPlaces = value.split('.')[1]?.length ?? 0;
  return decimalPlaces <= scale;
}

function isDecimalOne(value: string): boolean {
  return isDecimalWithScale(value, 4) && new Dec(value).eq(1);
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
