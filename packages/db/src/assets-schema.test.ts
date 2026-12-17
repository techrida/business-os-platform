import { readFileSync } from 'node:fs';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { assetAssignments, assetClasses, fixedAssets } from './schema/assets.js';
import {
  drizzleShape,
  parseSql,
  sortedTableShape,
  type SchemaShapeOptions,
} from './testing/schema-shape.js';
const SQL_TEXT = readFileSync(
  new URL('../migrations/0590_fixed_assets.sql', import.meta.url),
  'utf8',
);
const DRIZZLE: Record<string, PgTable> = {
  asset_classes: assetClasses,
  fixed_assets: fixedAssets,
  asset_assignments: assetAssignments,
};
const SHAPE_OPTIONS: SchemaShapeOptions = { includeColumnTypes: false, alterMode: 'existing' };
describe('0590 fixed assets schema', () => {
  const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);
  it('creates the three asset tables', () =>
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort()));
  it.each(Object.keys(DRIZZLE))('%s matches SQL columns, constraints and indexes', (name) => {
    const table = DRIZZLE[name]!;
    expect(getTableConfig(table).schema).toBe('app');
    expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(parsed.get(name)!),
    );
  });
  it('attaches audit and tenant RLS to all tables', () => {
    expect(
      [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'/g)].map((m) => m[1]).sort(),
    ).toEqual(Object.keys(DRIZZLE).sort());
    expect(
      [...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'/g)]
        .map((m) => m[1])
        .sort(),
    ).toEqual(Object.keys(DRIZZLE).sort());
  });
  it('adds the expected source and history guards', () => {
    expect(SQL_TEXT).toContain('fixed_assets_tenant_org_receipt_serial_unique');
    expect(SQL_TEXT).toContain('asset_assignments_tenant_org_asset_open_unique');
    expect(SQL_TEXT).toContain('fixed_assets_cost_locked_check');
    expect(SQL_TEXT).toContain('asset_assignments_closed_check');
  });
});
