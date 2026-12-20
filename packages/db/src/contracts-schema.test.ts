// The Drizzle schema of 0925_contracts (src/schema/contracts.ts) must describe the SQL: the same columns, foreign
// keys (name, columns, parent table and parent columns), unique keys and indexes (name and columns) and checks (name
// only), and the allow-lists must equal the exported catalogues. The last block migrates a real database through
// 0925 and runs the tenancy, audit and tenant policy checks on it (needs Docker).
// Run with: pnpm --filter @bos/db exec vitest run src/contracts-schema.test.ts
import { existsSync, readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { assertRls } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';

import {
  CONTRACT_RENDER_STATES,
  CONTRACT_SIGNED_VIA,
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  CONTRACT_VERSION_STATUSES,
  contracts,
  contractVersions,
} from './schema/contracts.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = [
  readFileSync(new URL('../migrations/0925_contracts.sql', import.meta.url), 'utf8'),
  readFileSync(new URL('../migrations/0960_contract_version_route.sql', import.meta.url), 'utf8'),
].join('\n');
/** 0981/0982 unify the party tables. They land with W1-DB-MIGRATION; apply them when present. */
const readWhenPresent = (file: string): string => {
  const url = new URL(`../migrations/${file}`, import.meta.url);
  return existsSync(url) ? readFileSync(url, 'utf8') : '';
};
const UNIFY_SQL = readWhenPresent('0981_party_unified_schema.sql');
const CLEANUP_SQL = readWhenPresent('0982_party_unified_cleanup.sql');
const HAS_UNIFY = UNIFY_SQL !== '' && CLEANUP_SQL !== '';

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

interface Shape {
  columns: string[];
  names: Record<Kind, string[]>;
}

const empty = (): Shape => ({
  columns: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** Constraints that live in SQL only: none in 0925 (the deferrable current-version FK is declared in Drizzle too). */
const SQL_ONLY: string[] = [];

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');

/** One comparable line per constraint: the name, plus its columns (and parent, for a foreign key). */
function sqlEntry(kind: Kind, name: string, definition: string): string {
  if (kind === 'foreignKey') {
    const m = /^FOREIGN KEY \(([^)]*)\) REFERENCES "app"\."(\w+)"\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed foreign key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')}) -> ${m[2] ?? ''}(${cols(m[3] ?? '')})`;
  }
  if (kind === 'unique') {
    const m = /^UNIQUE\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed unique key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')})`;
  }
  return name;
}

function kindOf(definition: string): Kind {
  if (definition.startsWith('FOREIGN KEY')) return 'foreignKey';
  if (definition.startsWith('UNIQUE')) return 'unique';
  if (definition.startsWith('CHECK')) return 'check';
  throw new Error(`unknown constraint: ${definition}`);
}

/** Tables, columns and named constraints/indexes, read from the migration text. */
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
        shape.names[kind].push(sqlEntry(kind, constraint[1] ?? '', constraint[2] ?? ''));
        continue;
      }
      const column = /^\s*"(\w+)" /.exec(line);
      if (column) shape.columns.push(column[1] ?? '');
    }
  }
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" ADD COLUMN IF NOT EXISTS "(\w+)"/g)) {
    shapeOf(m[1] ?? '').columns.push(m[2] ?? '');
  }
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" ADD CONSTRAINT "(\w+)" (.*);/g)) {
    if (SQL_ONLY.includes(m[2] ?? '')) continue;
    const kind = kindOf(m[3] ?? '');
    shapeOf(m[1] ?? '').names[kind].push(sqlEntry(kind, m[2] ?? '', m[3] ?? ''));
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\)/g,
  )) {
    shapeOf(m[2] ?? '').names.index.push(`${m[1] ?? ''} (${cols(m[3] ?? '')})`);
  }
  return tables;
}

/** Removes the constraint or index `name` (with or without its column list) from `shape`. */
function dropName(shape: Shape, name: string): void {
  for (const kind of Object.keys(shape.names) as Kind[]) {
    shape.names[kind] = shape.names[kind].filter((e) => e !== name && !e.startsWith(`${name} (`));
  }
}

/** Applies the table alters of 0981/0982 without adding tables this file does not model. */
function applyAlters(tables: Map<string, Shape>, text: string): void {
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" ADD COLUMN "(\w+)" /g)) {
    tables.get(m[1] ?? '')?.columns.push(m[2] ?? '');
  }
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" DROP CONSTRAINT "(\w+)";/g)) {
    const shape = tables.get(m[1] ?? '');
    if (shape) dropName(shape, m[2] ?? '');
  }
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" DROP COLUMN "(\w+)";/g)) {
    const shape = tables.get(m[1] ?? '');
    if (shape) shape.columns = shape.columns.filter((c) => c !== m[2]);
  }
  for (const m of text.matchAll(/DROP INDEX (?:IF EXISTS )?"app"\."(\w+)";/g)) {
    for (const shape of tables.values()) dropName(shape, m[1] ?? '');
  }
  for (const m of text.matchAll(/DROP TABLE (?:IF EXISTS )?"app"\."(\w+)";/g)) {
    tables.delete(m[1] ?? '');
  }
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" ADD CONSTRAINT "(\w+)" (.*);/g)) {
    const shape = tables.get(m[1] ?? '');
    if (!shape) continue;
    const kind = kindOf(m[3] ?? '');
    shape.names[kind].push(sqlEntry(kind, m[2] ?? '', m[3] ?? ''));
  }
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    names: {
      foreignKey: config.foreignKeys.map((fk) => {
        const ref = fk.reference();
        const parent = getTableConfig(ref.foreignTable).name;
        const own = ref.columns.map((c) => c.name).join(',');
        const theirs = ref.foreignColumns.map((c) => c.name).join(',');
        return `${fk.getName()} (${own}) -> ${parent}(${theirs})`;
      }),
      unique: config.uniqueConstraints.map(
        (u) => `${u.getName() ?? '(unnamed)'} (${u.columns.map((c) => c.name).join(',')})`,
      ),
      check: config.checks.map((c) => c.name),
      index: config.indexes.map(
        (i) =>
          `${i.config.name ?? '(unnamed)'} (${i.config.columns
            .map((c) => ('name' in c ? c.name : '(sql)'))
            .join(',')})`,
      ),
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

const DRIZZLE: Record<string, PgTable> = { contracts, contract_versions: contractVersions };

/** The quoted values of the one-line CHECK `name`. */
function allowList(name: string): string[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(`CONSTRAINT "${escaped}" CHECK \\((.*)\\)[,;]?$`, 'm').exec(SQL_TEXT);
  if (!line) throw new Error(`no check ${name}`);
  return [...(line[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

describe('0925_contracts and src/schema/contracts.ts', () => {
  const parsed = parseSql(SQL_TEXT);
  if (HAS_UNIFY) {
    applyAlters(parsed, UNIFY_SQL);
    applyAlters(parsed, CLEANUP_SQL);
  }

  it('creates two tables', () => {
    expect([...parsed.keys()]).toEqual(['contracts', 'contract_versions']);
  });

  it.each(Object.entries(DRIZZLE))(
    '%s describes the same columns, keys, checks and indexes',
    (name, table) => {
      expect(getTableConfig(table).schema).toBe('app');
      expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name) ?? empty()));
    },
  );

  it('keeps the allow-lists equal to the exported catalogues', () => {
    expect(allowList('contracts_contract_type_check')).toEqual([...CONTRACT_TYPES]);
    expect(allowList('contracts_status_check')).toEqual([...CONTRACT_STATUSES]);
    expect(allowList('contract_versions_status_check')).toEqual([...CONTRACT_VERSION_STATUSES]);
    expect(allowList('contract_versions_render_state_check')).toEqual([...CONTRACT_RENDER_STATES]);
    expect(allowList('contract_versions_signed_via_check')).toEqual([...CONTRACT_SIGNED_VIA]);
  });

  it('allows one live contract per quotation and one live version per contract', () => {
    expect(SQL_TEXT).toContain(
      'CREATE UNIQUE INDEX "contracts_one_live_per_quotation_idx" ON "app"."contracts" USING btree ("tenant_id", "organization_id", "quotation_id") WHERE "quotation_id" IS NOT NULL AND "status" <> \'cancelled\';',
    );
    expect(SQL_TEXT).toContain(
      'CREATE UNIQUE INDEX "contract_versions_one_live_idx" ON "app"."contract_versions" USING btree ("tenant_id", "contract_id") WHERE "status" IN (\'draft\', \'pending_approval\', \'returned\', \'approved\', \'out_for_signature\');',
    );
  });

  it('defers the current-version foreign key to commit', () => {
    expect(SQL_TEXT).toMatch(
      /ADD CONSTRAINT "contracts_current_version_fk" .* DEFERRABLE INITIALLY DEFERRED;/,
    );
  });

  it('guards the version content with a trigger', () => {
    expect(SQL_TEXT).toContain(
      'CREATE TRIGGER "contract_versions_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."contract_versions"',
    );
    expect(SQL_TEXT).toContain(
      'REVOKE EXECUTE ON FUNCTION "app"."contract_versions_guard"() FROM PUBLIC;',
    );
  });

  it('is audited and has the tenant row rule', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(attached).toEqual(Object.keys(DRIZZLE));
    const rls = [...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(rls).toEqual(Object.keys(DRIZZLE));
  });
});

describe('0925_contracts on a migrated database', () => {
  let testDb: TestDatabase;
  let owner: Pool;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  }, 120_000);

  afterAll(async () => {
    await owner?.end();
    await testDb?.drop();
  });

  it('applies and passes the tenancy, audit and tenant policy checks', async () => {
    const { rows } = await owner.query<{ name: string }>(
      "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'app' AND tablename IN ('contracts', 'contract_versions') ORDER BY 1",
    );
    expect(rows.map((r) => r.name)).toEqual(['contract_versions', 'contracts']);
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    await expect(assertRls(owner)).resolves.toBeUndefined();
  });
});
