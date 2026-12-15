import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  stockTransferLines,
  stockTransferSerials,
  stockTransfers,
} from './schema/supply-transfers.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0770_stock_transfers.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  stock_transfers: stockTransfers,
  stock_transfer_lines: stockTransferLines,
  stock_transfer_serials: stockTransferSerials,
};
const TABLES = Object.keys(DRIZZLE).map((table) => `app.${table}`);

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

const indexColumns = (list: string[]) =>
  list
    .map((column) => (column.includes('(') ? '(sql)' : column.replaceAll('"', '').trim()))
    .join(',');

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape: Shape = { columns: [], constraints: [], indexes: [] };
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" /.exec(line);
      if (constraint) shape.constraints.push(constraint[1] ?? '');
      else {
        const column = /^\s*"(\w+)" /.exec(line);
        if (column) shape.columns.push(column[1] ?? '');
      }
    }
    tables.set(block[1] ?? '', shape);
  }
  for (const match of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(((?:[^()]|\([^()]*\))*)\);$/gm,
  )) {
    tables
      .get(match[2] ?? '')
      ?.indexes.push(`${match[1] ?? ''} (${indexColumns((match[3] ?? '').split(','))})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((column) => column.name),
    constraints: [
      ...config.foreignKeys.map((foreignKey) => foreignKey.getName()),
      ...config.uniqueConstraints.map((unique) => unique.getName() ?? '(unnamed)'),
      ...config.checks.map((check) => check.name),
    ],
    indexes: config.indexes.map(
      (index) =>
        `${index.config.name ?? '(unnamed)'} (${index.config.columns
          .map((column) => ('name' in column ? column.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  constraints: [...shape.constraints].sort(),
  indexes: [...shape.indexes].sort(),
});

let testDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
});

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});

describe('the Drizzle tables describe the SQL', () => {
  it('the Drizzle tables describe the SQL', () => {
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
  });
});

describe('tenancy, audit and row-level security checks find nothing', () => {
  it('tenancy, audit and row-level security checks find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = (await checkRls(owner)).filter((violation) => TABLES.includes(violation.table));
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });
});
