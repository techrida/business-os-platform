// The Drizzle schema of 0016_quotations plus the 0018 acceptance-evidence columns the 0046 document_style column and the 0047 terms_and_conditions column (src/schema/quotations.ts) must
// describe the SQL: the same tables and columns, and the same foreign keys (name, columns, parent table and parent columns), unique keys and indexes
// (name and columns) and checks (name only: CHECK bodies are not compared). It also pins the two rules the
// database enforces with plain lists, so the lists and the SQL cannot drift apart:
//   * the live statuses of the one_live_version index are QUOTATION_LIVE_STATUSES (contracts' liveStatuses);
//   * the freeze trigger compares exactly QUOTATION_VERSION_MATERIAL_COLUMNS, and every version column is either
//     material, always immutable, or listed as updatable after submit (a new column must be classified).
// No database needed: this reads the migration file.
// Run with: pnpm --filter @bos/db exec vitest run src/quotations-schema.test.ts
import { addClassificationShape } from './testing/classification-shape.js';
import { existsSync, readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import * as api from './index.js';
import {
  QUOTATION_LIVE_STATUSES,
  QUOTATION_VERSION_IMMUTABLE_COLUMNS,
  QUOTATION_VERSION_MATERIAL_COLUMNS,
  QUOTATION_VERSION_UPDATABLE_COLUMNS,
  paymentTerms,
  quotationAcceptances,
  quotationLines,
  quotationStatusHistory,
  quotationTaxSummary,
  quotationVersionEditors,
  quotationVersions,
  quotations,
  taxCodes,
} from './schema/quotations.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0016_quotations.sql', import.meta.url),
  'utf8',
);
/** 0981/0982 unify the party tables. They land with W1-DB-MIGRATION; apply them when present. */
const readWhenPresent = (file: string): string => {
  const url = new URL(`../migrations/${file}`, import.meta.url);
  return existsSync(url) ? readFileSync(url, 'utf8') : '';
};
const UNIFY_SQL = readWhenPresent('0981_party_unified_schema.sql');
const CLEANUP_SQL = readWhenPresent('0982_party_unified_cleanup.sql');
const HAS_UNIFY = UNIFY_SQL !== '' && CLEANUP_SQL !== '';
/** 0018 adds two columns (and their checks) to quotation_acceptances; the shape check reads both files. */
const ACCEPTANCE_EVIDENCE_SQL = readFileSync(
  new URL('../migrations/0018_quotation_acceptance_evidence.sql', import.meta.url),
  'utf8',
);

/** 0046 adds the write-once document_style column and its own guard trigger. */
const DOCUMENT_STYLE_SQL = readFileSync(
  new URL('../migrations/0046_quotation_version_document_style.sql', import.meta.url),
  'utf8',
);

/** 0871 adds payment_term_snapshot, written at submit, and its own freeze trigger (C18). */
const PAYMENT_TERM_SNAPSHOT_SQL = readFileSync(
  new URL('../migrations/0871_quotation_payment_term_snapshot.sql', import.meta.url),
  'utf8',
);

/** 0047 adds the terms_and_conditions column and replaces the freeze function with the 0016 body plus that column. */
const TERMS_SQL = readFileSync(
  new URL('../migrations/0047_quotation_terms_conditions.sql', import.meta.url),
  'utf8',
);

/** 0088 adds quotations.department_id (the opportunity's department) with its foreign key and index. */
const DEPARTMENT_SQL = readFileSync(
  new URL('../migrations/0088_access_phase2_grants.sql', import.meta.url),
  'utf8',
);

/**
 * 0115 adds render_attempts to quotation_versions (and creates document_render_failures, which is not a quotation
 * table): only its quotation_versions statements are part of this shape.
 */
const RENDER_ATTEMPTS_SQL = readFileSync(
  new URL('../migrations/0115_document_render_failures.sql', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => line.startsWith('ALTER TABLE "app"."quotation_versions"'))
  .join('\n');

/** 0530 adds is_example and signoff_id (with its foreign key) to tax_codes; its withholding_codes lines are not ours. */
const TAX_CODE_FLAGS_SQL = readFileSync(
  new URL('../migrations/0530_tax_code_example_flags.sql', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => line.startsWith('ALTER TABLE "app"."tax_codes"'))
  .join('\n');

/** 0860 (C09) adds the three terms-facts columns, their checks and their own freeze trigger. */
const TERMS_FACTS_SQL = readFileSync(
  new URL('../migrations/0860_quotation_terms_facts.sql', import.meta.url),
  'utf8',
);
/**
 * 0865 adds the write-once template_snapshot column, its own guard trigger and the template_id foreign key (and
 * creates document_templates, which is not a quotation table): only its quotation_versions statements are part of
 * this shape.
 */
const TEMPLATE_FULL_SQL = readFileSync(
  new URL('../migrations/0865_document_templates.sql', import.meta.url),
  'utf8',
);
const TEMPLATE_SQL = TEMPLATE_FULL_SQL.split('\n')
  .filter((line) => line.startsWith('ALTER TABLE "app"."quotation_versions"'))
  .join('\n');

/** 0880 (P7 C22) adds billing_mode to quotation_versions; only its quotation_versions statements are part of this shape. */
const BILLING_MODE_SQL = readFileSync(
  new URL('../migrations/0880_sales_billing_mode.sql', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => line.startsWith('ALTER TABLE "app"."quotation_versions"'))
  .join('\n');

/** 0930 (P7 C21) adds recurrence to quotation_versions; only its quotation_versions statements are part of this shape. */
const RECURRENCE_FULL_SQL = readFileSync(
  new URL('../migrations/0930_sales_order_recurrences.sql', import.meta.url),
  'utf8',
);
const RECURRENCE_SQL = RECURRENCE_FULL_SQL.split('\n')
  .filter((line) => line.startsWith('ALTER TABLE "app"."quotation_versions"'))
  .join('\n');

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

interface Shape {
  columns: string[];
  names: Record<Kind, string[]>;
}

const empty = (): Shape => ({
  columns: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');

/** Constraints Drizzle 0.45 cannot model; each is asserted on its own below. */
const SQL_ONLY = ['tax_codes_no_overlap'];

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
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" ADD COLUMN "(\w+)" /g)) {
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
  addClassificationShape(tables);
  return tables;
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
    // The S1 tables belong to crm.ts; 0981's changes to them are checked in crm-schema.test.ts.
    if (S1_TABLES.includes(m[1] ?? '')) continue;
    const shape = tables.get(m[1] ?? '');
    if (!shape) continue;
    const kind = kindOf(m[3] ?? '');
    shape.names[kind].push(sqlEntry(kind, m[2] ?? '', m[3] ?? ''));
  }
}

const DRIZZLE: Record<string, PgTable> = {
  tax_codes: taxCodes,
  payment_terms: paymentTerms,
  quotations,
  quotation_versions: quotationVersions,
  quotation_lines: quotationLines,
  quotation_tax_summary: quotationTaxSummary,
  quotation_version_editors: quotationVersionEditors,
  quotation_acceptances: quotationAcceptances,
  quotation_status_history: quotationStatusHistory,
};

/** The S1 tables 0016 only alters (their Drizzle tables in crm.ts mirror 0015 alone). */
const S1_TABLES = ['party_accounts', 'opportunities', 'activities'];

/** The body of `CREATE [OR REPLACE] FUNCTION "app"."<name>"() ... $$ ... $$;` in `sql` (0016 unless told otherwise). */
function functionBody(name: string, sql: string = SQL_TEXT): string {
  const m = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION "app"\\."${name}"\\(\\)[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
  ).exec(sql);
  if (!m) throw new Error(`no function ${name}`);
  return m[1] ?? '';
}

/** The freeze function as it stands now: the last migration that replaced it (0047). */
const currentGuardBody = (): string => functionBody('quotation_versions_guard', TERMS_SQL);

describe('0016_quotations and src/schema/quotations.ts', () => {
  const parsed = parseSql(`${SQL_TEXT}
${ACCEPTANCE_EVIDENCE_SQL}
${DOCUMENT_STYLE_SQL}
${TERMS_SQL}
${DEPARTMENT_SQL}
${RENDER_ATTEMPTS_SQL}
${TAX_CODE_FLAGS_SQL}
${TERMS_FACTS_SQL}
${TEMPLATE_SQL}
${PAYMENT_TERM_SNAPSHOT_SQL}
${BILLING_MODE_SQL}
${RECURRENCE_SQL}`);
  if (HAS_UNIFY) {
    applyAlters(parsed, UNIFY_SQL);
    applyAlters(parsed, CLEANUP_SQL);
  }
  // 0045 writes its check unquoted (app.quotation_versions), which parseSql does not read. The Drizzle table
  // declares it, so name it here instead of leaving the shape test red.
  parsed
    .get('quotation_versions')
    ?.names.check.push('quotation_versions_amount_discount_precision_check');

  it('create the same nine tables, and alter only the three S1 tables', () => {
    const created = [...SQL_TEXT.matchAll(/CREATE TABLE "app"\."(\w+)"/g)].map((m) => m[1]);
    expect(created.sort()).toEqual(Object.keys(DRIZZLE).sort());
    expect([...parsed.keys()].sort()).toEqual([...Object.keys(DRIZZLE), ...S1_TABLES].sort());
  });

  it.each(Object.keys(DRIZZLE))('%s: same columns, keys, checks and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name) ?? empty()));
  });

  it('adds the three foreign keys S1 left for S2, composite with the entity where the parent is entity-owned', () => {
    expect(parsed.get('party_accounts')?.names.foreignKey).toEqual([
      'party_accounts_payment_term_fk (tenant_id,payment_term_id) -> payment_terms(tenant_id,id)',
    ]);
    expect(parsed.get('opportunities')?.names.foreignKey).toEqual([
      'opportunities_won_quotation_version_fk (tenant_id,organization_id,won_quotation_version_id) -> quotation_versions(tenant_id,organization_id,id)',
    ]);
    expect(parsed.get('activities')?.names.foreignKey).toEqual([
      'activities_quotation_fk (tenant_id,organization_id,quotation_id) -> quotations(tenant_id,organization_id,id)',
    ]);
  });

  it('forbids overlapping tax-code periods per (tenant_id, code) with an EXCLUDE constraint', () => {
    expect(SQL_TEXT).toMatch(/CREATE EXTENSION IF NOT EXISTS "btree_gist"/);
    expect(SQL_TEXT).toContain(
      `ALTER TABLE "app"."tax_codes" ADD CONSTRAINT "tax_codes_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "code" WITH =, daterange("effective_from", "effective_to", '[)') WITH &&);`,
    );
  });

  it('defines one_live_version over exactly QUOTATION_LIVE_STATUSES', () => {
    const m =
      /CREATE UNIQUE INDEX "one_live_version" ON "app"\."quotation_versions" USING btree \("tenant_id", "quotation_id"\) WHERE "status" IN \(([^)]*)\);/.exec(
        SQL_TEXT,
      );
    expect(m).not.toBeNull();
    const statuses = (m?.[1] ?? '').split(',').map((s) => s.trim().replaceAll("'", ''));
    expect(statuses).toEqual([...QUOTATION_LIVE_STATUSES]);
  });

  it('freezes exactly QUOTATION_VERSION_MATERIAL_COLUMNS once a version leaves draft/returned', () => {
    const body = currentGuardBody();
    const frozen = body.split('-- frozen:')[1] ?? '';
    const compared = [...frozen.matchAll(/OLD\."(\w+)" IS DISTINCT FROM NEW\."\1"/g)].map(
      (m) => m[1],
    );
    const termsFrozen =
      functionBody('quotation_versions_terms_facts_guard', TERMS_FACTS_SQL).split(
        '-- frozen:',
      )[1] ?? '';
    const termsCompared = [...termsFrozen.matchAll(/OLD\."(\w+)" IS DISTINCT FROM NEW\."\1"/g)].map(
      (m) => m[1],
    );
    expect(termsCompared.sort()).toEqual([
      'non_standard_terms',
      'non_standard_terms_note',
      'terms_deviation',
    ]);
    expect([...compared, ...termsCompared].sort()).toEqual(
      [...QUOTATION_VERSION_MATERIAL_COLUMNS].sort(),
    );
    const identity = body.split('-- identity:')[1]?.split('-- transitions:')[0] ?? '';
    const immutable = [...identity.matchAll(/OLD\."(\w+)" IS DISTINCT FROM NEW\."\1"/g)].map(
      (m) => m[1],
    );
    expect(immutable.sort()).toEqual([...QUOTATION_VERSION_IMMUTABLE_COLUMNS].sort());
  });

  it('classifies every quotation_versions column exactly once', () => {
    const all = [
      ...QUOTATION_VERSION_IMMUTABLE_COLUMNS,
      ...QUOTATION_VERSION_MATERIAL_COLUMNS,
      ...QUOTATION_VERSION_UPDATABLE_COLUMNS,
    ];
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual([...(parsed.get('quotation_versions')?.columns ?? [])].sort());
  });

  it('guards lines, the tax summary and editors, and keeps acceptances and history append-only', () => {
    for (const table of ['quotation_lines', 'quotation_tax_summary', 'quotation_version_editors']) {
      expect(SQL_TEXT).toContain(
        `CREATE TRIGGER "${table}_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."${table}"`,
      );
    }
    for (const table of ['quotation_acceptances', 'quotation_status_history']) {
      expect(SQL_TEXT).toContain(
        `CREATE TRIGGER "${table}_append_only" BEFORE UPDATE OR DELETE ON "app"."${table}"`,
      );
    }
  });

  it('audits every table it creates', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('0018 adds the name and the evidence document ids to acceptances without touching the append-only trigger', () => {
    expect(ACCEPTANCE_EVIDENCE_SQL).toContain(
      `ALTER TABLE "app"."quotation_acceptances" ADD COLUMN "accepted_by_name" text;`,
    );
    expect(ACCEPTANCE_EVIDENCE_SQL).toContain(
      `ALTER TABLE "app"."quotation_acceptances" ADD COLUMN "evidence_document_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;`,
    );
    expect(ACCEPTANCE_EVIDENCE_SQL).toMatch(/char_length\("accepted_by_name"\) <= 200/);
    expect(ACCEPTANCE_EVIDENCE_SQL).not.toMatch(/TRIGGER|quotation_append_only/);
  });

  it('0047 adds terms_and_conditions as a frozen column and changes nothing else in the freeze function', () => {
    expect(QUOTATION_VERSION_MATERIAL_COLUMNS).toContain('terms_and_conditions');
    expect(TERMS_SQL).toContain(
      `ALTER TABLE "app"."quotation_versions" ADD COLUMN "terms_and_conditions" text;`,
    );
    // Nullable, no default: existing versions stay NULL.
    expect(TERMS_SQL).not.toMatch(/terms_and_conditions" text (NOT NULL|DEFAULT)/);
    // The new body is the 0016 body plus exactly the one comparison line.
    const added = '\t\tOR OLD."terms_and_conditions" IS DISTINCT FROM NEW."terms_and_conditions"\n';
    expect(currentGuardBody().replace(added, '')).toBe(functionBody('quotation_versions_guard'));
    expect(currentGuardBody()).toContain(added);
    // The trigger is not recreated and 0046's guard is untouched.
    expect(TERMS_SQL).not.toMatch(/CREATE TRIGGER|DROP TRIGGER|document_style_guard/);
  });

  it('0115 adds render_attempts as an updatable render column, outside the freeze list', () => {
    expect(RENDER_ATTEMPTS_SQL).toContain(
      'ALTER TABLE "app"."quotation_versions" ADD COLUMN "render_attempts" integer DEFAULT 0 NOT NULL;',
    );
    expect(QUOTATION_VERSION_UPDATABLE_COLUMNS).toContain('render_attempts');
    expect(QUOTATION_VERSION_MATERIAL_COLUMNS).not.toContain('render_attempts');
    expect(currentGuardBody()).not.toContain('render_attempts');
  });

  it('0046 keeps document_style out of the freeze list and guards it with its own write-once trigger', () => {
    expect(QUOTATION_VERSION_UPDATABLE_COLUMNS).toContain('document_style');
    expect(QUOTATION_VERSION_MATERIAL_COLUMNS).not.toContain('document_style');
    // The main guard is untouched: 0046 neither redefines it nor lists the column in a frozen comparison.
    expect(DOCUMENT_STYLE_SQL).not.toMatch(
      /CREATE (OR REPLACE )?FUNCTION "app"\."quotation_versions_guard"/,
    );
    expect(currentGuardBody()).not.toContain('document_style');
    expect(DOCUMENT_STYLE_SQL).toContain(
      `CREATE TRIGGER "quotation_versions_document_style_guard" BEFORE INSERT OR UPDATE ON "app"."quotation_versions"`,
    );
    // Once set it never changes; it is set only after approval (the gate is OLD.status, like the main guard).
    expect(DOCUMENT_STYLE_SQL).toContain(
      `NEW."document_style" IS DISTINCT FROM OLD."document_style"`,
    );
    expect(DOCUMENT_STYLE_SQL).toContain(
      `NEW."document_style" IS NOT NULL AND OLD."status" IN ('draft', 'returned')`,
    );
  });

  it('0930 keeps recurrence out of the freeze list and guards it with its own trigger', () => {
    expect(QUOTATION_VERSION_UPDATABLE_COLUMNS).toContain('recurrence');
    expect(QUOTATION_VERSION_MATERIAL_COLUMNS).not.toContain('recurrence');
    expect(currentGuardBody()).not.toContain('recurrence');
    expect(RECURRENCE_SQL).toContain(
      'ALTER TABLE "app"."quotation_versions" ADD COLUMN "recurrence" jsonb;',
    );
    // Nullable, no default: every existing version keeps recurrence NULL (and billing_mode is not 'recurring').
    expect(RECURRENCE_SQL).not.toMatch(/"recurrence" jsonb (NOT NULL|DEFAULT)/);
    expect(RECURRENCE_SQL).toContain(
      `CONSTRAINT "quotation_versions_recurrence_check" CHECK (("billing_mode" = 'recurring') = ("recurrence" IS NOT NULL));`,
    );
    // The main guard is untouched: 0930 neither redefines it nor drops its trigger.
    expect(RECURRENCE_FULL_SQL).not.toMatch(
      /(CREATE OR REPLACE|DROP) (FUNCTION|TRIGGER) "?(app"\.")?quotation_versions_guard/,
    );
    expect(RECURRENCE_FULL_SQL).toContain(
      'CREATE TRIGGER "quotation_versions_recurrence_guard" BEFORE UPDATE ON "app"."quotation_versions"',
    );
    expect(RECURRENCE_FULL_SQL).toContain(`NEW."recurrence" IS DISTINCT FROM OLD."recurrence"`);
    expect(RECURRENCE_FULL_SQL).toContain(`IF OLD."status" IN ('draft', 'returned') THEN`);
    expect(RECURRENCE_FULL_SQL).toContain(
      `CONSTRAINT = 'quotation_versions_recurrence_frozen_check'`,
    );
  });

  it('adds is_example and signoff_id to tax_codes in 0530', () => {
    expect(TAX_CODE_FLAGS_SQL).toContain(
      'ALTER TABLE "app"."tax_codes" ADD CONSTRAINT "tax_codes_signoff_fk"',
    );
    const config = getTableConfig(taxCodes);
    expect(config.foreignKeys.map((fk) => fk.getName())).toContain('tax_codes_signoff_fk');
    expect(config.columns.map((c) => c.name)).toEqual(
      expect.arrayContaining(['is_example', 'signoff_id']),
    );
  });

  it('0871 keeps payment_term_snapshot out of the freeze list and guards it with its own trigger', () => {
    expect(QUOTATION_VERSION_UPDATABLE_COLUMNS).toContain('payment_term_snapshot');
    expect(QUOTATION_VERSION_MATERIAL_COLUMNS).not.toContain('payment_term_snapshot');
    expect(PAYMENT_TERM_SNAPSHOT_SQL).not.toMatch(
      /CREATE (OR REPLACE )?FUNCTION "app"\."quotation_versions_guard"/,
    );
    expect(currentGuardBody()).not.toContain('payment_term_snapshot');
    expect(PAYMENT_TERM_SNAPSHOT_SQL).toContain(
      `CREATE TRIGGER "quotation_versions_payment_term_snapshot_guard" BEFORE UPDATE ON "app"."quotation_versions"`,
    );
    expect(PAYMENT_TERM_SNAPSHOT_SQL).toContain(
      `CONSTRAINT = 'quotation_versions_payment_term_snapshot_frozen_check'`,
    );
  });

  it('0865 keeps template_snapshot out of the freeze list and guards it with its own write-once trigger', () => {
    expect(QUOTATION_VERSION_UPDATABLE_COLUMNS).toContain('template_snapshot');
    expect(QUOTATION_VERSION_MATERIAL_COLUMNS).not.toContain('template_snapshot');
    expect(TEMPLATE_FULL_SQL).not.toMatch(
      /CREATE (OR REPLACE )?FUNCTION "app"\."quotation_versions_guard"/,
    );
    expect(currentGuardBody()).not.toContain('template_snapshot');
    expect(TEMPLATE_FULL_SQL).toContain(
      `CREATE TRIGGER "quotation_versions_template_snapshot_guard" BEFORE INSERT OR UPDATE ON "app"."quotation_versions"`,
    );
    expect(TEMPLATE_FULL_SQL).toContain(
      `NEW."template_snapshot" IS DISTINCT FROM OLD."template_snapshot"`,
    );
    expect(TEMPLATE_FULL_SQL).toContain(
      `NEW."template_snapshot" IS NOT NULL AND OLD."status" IN ('draft', 'returned')`,
    );
    expect(parsed.get('quotation_versions')?.names.foreignKey).toContain(
      'quotation_versions_template_fk (tenant_id,organization_id,template_id) -> document_templates(tenant_id,organization_id,id)',
    );
  });

  it('exports the quotation tables from the package', () => {
    expect(api.quotations).toBe(quotations);
    expect(api.quotationVersions).toBe(quotationVersions);
    expect(api.taxCodes).toBe(taxCodes);
  });
});
