// The SQL migration is the source of truth; this test keeps its table shape and safety hooks in step with Drizzle.
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import * as signingSchema from './schema/contract-signing.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0965_contract_signing.sql', import.meta.url),
  'utf8',
);

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

type Shape = {
  columns: string[];
  names: Record<Kind, string[]>;
};

const empty = (): Shape => ({
  columns: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

function kindOf(definition: string): Kind {
  if (definition.startsWith('FOREIGN KEY')) return 'foreignKey';
  if (definition.startsWith('UNIQUE')) return 'unique';
  if (definition.startsWith('CHECK')) return 'check';
  throw new Error(`unknown constraint: ${definition}`);
}

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  const shapeOf = (table: string) => {
    const shape = tables.get(table) ?? empty();
    tables.set(table, shape);
    return shape;
  };
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape = shapeOf(block[1] ?? '');
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" (.*)$/.exec(line);
      if (constraint) {
        const kind = kindOf(constraint[2] ?? '');
        shape.names[kind].push(constraint[1] ?? '');
        continue;
      }
      const column = /^\s*"(\w+)" /.exec(line);
      if (column) shape.columns.push(column[1] ?? '');
    }
  }
  for (const match of text.matchAll(/CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)"/g)) {
    shapeOf(match[2] ?? '').names.index.push(match[1] ?? '');
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((column) => column.name),
    names: {
      foreignKey: config.foreignKeys.map((foreignKey) => foreignKey.getName()),
      unique: config.uniqueConstraints.map((unique) => unique.getName() ?? '(unnamed)'),
      check: config.checks.map((check) => check.name),
      index: config.indexes.map((index) => index.config.name ?? '(unnamed)'),
    },
  };
}

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  names: {
    foreignKey: [...shape.names.foreignKey].sort(),
    unique: [...shape.names.unique].sort(),
    check: [...shape.names.check].sort(),
    index: [...shape.names.index].sort(),
  },
});

const tables = signingSchema as unknown as Record<string, PgTable>;
const DRIZZLE: Record<string, PgTable> = {
  contract_signature_requests: tables.contractSignatureRequests as PgTable,
  contract_signers: tables.contractSigners as PgTable,
  contract_signature_events: tables.contractSignatureEvents as PgTable,
};

describe('0965 contract signing schema', () => {
  const parsed = parseSql(SQL_TEXT);

  it('every constraint of 0965 is in the Drizzle file', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name) ?? empty()));
    }
  });

  it('audit, redaction and the tenant rule are attached', () => {
    expect(SQL_TEXT).toContain("SELECT audit.attach('app.contract_signers', '{code_hash}',");
    expect([...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\./g)]).toHaveLength(3);
    expect([...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\./g)]).toHaveLength(3);
    const statements = SQL_TEXT.split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter(Boolean);
    expect(statements.slice(-3)).toEqual([
      "SELECT app.enable_tenant_rls('app.contract_signature_requests');",
      "SELECT app.enable_tenant_rls('app.contract_signers');",
      "SELECT app.enable_tenant_rls('app.contract_signature_events');",
    ]);
  });
});
