// D1: migration 0575 and gl-runs.ts must describe the same columns, keys, checks and indexes.
import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { postingRuns } from './schema/gl-runs.js';

const SQL = readFileSync(new URL('../migrations/0575_posting_runs.sql', import.meta.url), 'utf8');
const cols = (value: string) => value.replaceAll('"', '').replaceAll(' ', '');

type Shape = {
  columns: string[];
  foreignKeys: string[];
  unique: string[];
  checks: string[];
  indexes: string[];
};

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  foreignKeys: [...shape.foreignKeys].sort(),
  unique: [...shape.unique].sort(),
  checks: [...shape.checks].sort(),
  indexes: [...shape.indexes].sort(),
});

function migrationShape(): Shape {
  const table = /CREATE TABLE "app"\."posting_runs" \(\n([\s\S]*?)\n\);/.exec(SQL);
  if (!table) throw new Error('0575 has no posting_runs table');

  const columns: string[] = [];
  const foreignKeys: string[] = [];
  const unique: string[] = [];
  const checks: string[] = [];
  const indexes: string[] = [];

  for (const line of (table[1] ?? '').split('\n')) {
    const column = /^\s*"(\w+)" /.exec(line);
    if (column) columns.push(column[1] ?? '');

    const constraint = /^\s*CONSTRAINT "(\w+)" (.*?),?$/.exec(line);
    if (!constraint) continue;
    const [, name = '', definition = ''] = constraint;
    if (definition.startsWith('FOREIGN KEY')) {
      const fk = /^FOREIGN KEY \(([^)]*)\) REFERENCES "app"\."(\w+)"\(([^)]*)\)/.exec(
        definition,
      );
      if (!fk) throw new Error(`unparsed foreign key ${name}: ${definition}`);
      foreignKeys.push(`${name} (${cols(fk[1] ?? '')}) -> ${fk[2]}(${cols(fk[3] ?? '')})`);
    } else if (definition.startsWith('UNIQUE')) {
      const key = /^UNIQUE\(([^)]*)\)/.exec(definition);
      if (!key) throw new Error(`unparsed unique key ${name}: ${definition}`);
      unique.push(`${name} (${cols(key[1] ?? '')})`);
    } else if (definition.startsWith('CHECK')) {
      checks.push(name);
    } else {
      throw new Error(`unknown constraint ${name}: ${definition}`);
    }
  }

  for (const index of SQL.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."posting_runs" USING btree \(([^)]*)\)/g,
  )) {
    indexes.push(`${index[1]} (${(index[2] ?? '').replaceAll('"', '').replaceAll(' ', '')})`);
  }

  return { columns, foreignKeys, unique, checks, indexes };
}

function drizzleShape(): Shape {
  const config = getTableConfig(postingRuns);
  return {
    columns: config.columns.map((column) => column.name),
    foreignKeys: config.foreignKeys.map((fk) => {
      const ref = fk.reference();
      const own = ref.columns.map((column) => column.name).join(',');
      const parent = getTableConfig(ref.foreignTable).name;
      const theirs = ref.foreignColumns.map((column) => column.name).join(',');
      return `${fk.getName()} (${own}) -> ${parent}(${theirs})`;
    }),
    unique: config.uniqueConstraints.map(
      (constraint) =>
        `${constraint.getName()} (${constraint.columns.map((column) => column.name).join(',')})`,
    ),
    checks: config.checks.map((constraint) => constraint.name),
    indexes: config.indexes.map(
      (index) =>
        `${index.config.name} (${index.config.columns
          .map((column) => ('name' in column ? column.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

describe('0575_posting_runs and src/schema/gl-runs.ts', () => {
  it('0575 and gl-runs.ts declare the same columns, keys, checks and indexes', () => {
    expect(getTableConfig(postingRuns).schema).toBe('app');
    expect(getTableConfig(postingRuns).name).toBe('posting_runs');
    expect(sorted(drizzleShape())).toEqual(sorted(migrationShape()));
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX "posting_runs_tenant_org_running_unique"[^\n]+WHERE "status" = 'running'/,
    );
    expect(SQL).toContain("SELECT audit.attach('app.posting_runs');");
    expect(SQL).toContain("SELECT app.enable_tenant_rls('app.posting_runs');");
  });
});
