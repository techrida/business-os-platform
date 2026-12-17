// The Drizzle schema of 0786_receipt_line_batches must describe the SQL: the same columns and named constraints.
// No database needed: this reads the migration file.
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { receiptLineBatches } from './schema/supply-receipt-batches.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
  type SchemaShapeOptions,
} from './testing/schema-shape.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0786_receipt_line_batches.sql', import.meta.url),
  'utf8',
);
const SHAPE_OPTIONS: SchemaShapeOptions = { includeColumnTypes: false, alterMode: 'existing' };

describe('0786_receipt_line_batches and src/schema/supply-receipt-batches.ts', () => {
  it('receipt_line_batches matches 0786', () => {
    const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);
    expect([...parsed.keys()]).toEqual(['receipt_line_batches']);
    const table = receiptLineBatches as PgTable;
    expect(getTableConfig(table).schema).toBe('app');
    expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(parsed.get('receipt_line_batches') ?? emptyTableShape()),
    );
  });
});
