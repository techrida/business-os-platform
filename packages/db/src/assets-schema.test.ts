import { readFileSync } from 'node:fs';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { assetAssignments, assetClasses, fixedAssets } from './schema/assets.js';
const SQL_TEXT = readFileSync(
  new URL('../migrations/0590_fixed_assets.sql', import.meta.url),
  'utf8',
);
const DRIZZLE: Record<string, PgTable> = {
  asset_classes: assetClasses,
  fixed_assets: fixedAssets,
  asset_assignments: assetAssignments,
};
type Shape = { columns: string[]; constraints: string[]; indexes: string[] };
const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');
function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape: Shape = { columns: [], constraints: [], indexes: [] };
    for (const line of (block[2] ?? '').split('\n')) {
      const c = /^\s*CONSTRAINT "(\w+)" /.exec(line);
      if (c) shape.constraints.push(c[1] ?? '');
      else {
        const col = /^\s*"(\w+)" /.exec(line);
        if (col) shape.columns.push(col[1] ?? '');
      }
    }
    tables.set(block[1] ?? '', shape);
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*?)\)(?: WHERE .*)?;$/gm,
  )) {
    const parts = (m[3] ?? '').split(/,(?![^()]*\))/);
    tables.get(m[2] ?? '')?.indexes.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
  }
  return tables;
}
function drizzleShape(table: PgTable): Shape {
  const c = getTableConfig(table);
  return {
    columns: c.columns.map((x) => x.name),
    constraints: [
      ...c.foreignKeys.map((x) => x.getName()),
      ...c.uniqueConstraints.map((x) => x.getName() ?? '(unnamed)'),
      ...c.checks.map((x) => x.name),
    ],
    indexes: c.indexes.map(
      (i) =>
        `${i.config.name ?? '(unnamed)'} (${i.config.columns.map((c) => ('name' in c ? c.name : '(sql)')).join(',')})`,
    ),
  };
}
const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});
describe('0590 fixed assets schema', () => {
  const parsed = parseSql(SQL_TEXT);
  it('creates the three asset tables', () =>
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort()));
  it.each(Object.keys(DRIZZLE))('%s matches SQL columns, constraints and indexes', (name) => {
    const table = DRIZZLE[name]!;
    expect(getTableConfig(table).schema).toBe('app');
    expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name)!));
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
