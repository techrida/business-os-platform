// 0650_payroll_runs + 0655_payslip_publication + 0660_payslip_payout_links and src/schema/payroll-runs.ts (P7 unit
// F31, widened by F32). D1: the Drizzle table describes the SQL after the three migrations. D2: the publication
// checks, the widened status check and the document FK.
// Run with: pnpm --filter @bos/db exec vitest run src/payslip-publication-schema.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { payslips } from './schema/payroll-runs.js';
import { inFixtureTx } from './testing/fixtures.js';
import { createPayrollBase } from './testing/payroll-fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_0650 = readFileSync(
  new URL('../migrations/0650_payroll_runs.sql', import.meta.url),
  'utf8',
);
const SQL_0655 = readFileSync(
  new URL('../migrations/0655_payslip_publication.sql', import.meta.url),
  'utf8',
);
const SQL_0660 = readFileSync(
  new URL('../migrations/0660_payslip_payout_links.sql', import.meta.url),
  'utf8',
);
// payslips_paid_payout_fk is declared in SQL only (0660): payouts.ts imports payroll-runs.ts, so the reverse import
// would be a cycle.
const SQL_ONLY_CONSTRAINTS = ['payslips_paid_payout_fk'];

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

interface Shape {
  columns: string[];
  defaults: string[];
  names: Record<Kind, string[]>;
}

const empty = (): Shape => ({
  columns: [],
  defaults: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');
const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');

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

/** The payslips table as 0650 creates it and 0655 alters it. */
function payslipsShape(): Shape {
  const shape = empty();
  const table = /CREATE TABLE "app"\."payslips" \(\n([\s\S]*?)\n\);/g.exec(SQL_0650);
  if (!table) throw new Error('0650 does not create app.payslips');
  for (const line of (table[1] ?? '').split('\n')) {
    const constraint = /^\s*CONSTRAINT "(\w+)" (.*)$/.exec(line);
    if (constraint) {
      const kind = kindOf(constraint[2] ?? '');
      shape.names[kind].push(sqlEntry(kind, constraint[1] ?? '', constraint[2] ?? ''));
      continue;
    }
    const column = /^\s*"(\w+)" /.exec(line);
    if (column) {
      shape.columns.push(column[1] ?? '');
      if (/\bDEFAULT\b/.test(line)) shape.defaults.push(column[1] ?? '');
    }
  }
  const index = /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."payslips" USING btree \((.*?)\);$/gm;
  for (const m of SQL_0650.matchAll(index)) {
    const parts = (m[2] ?? '').split(/,(?![^(]*\))/);
    shape.names.index.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
  }
  for (const alter of `${SQL_0655}\n${SQL_0660}`.matchAll(
    /^ALTER TABLE "app"\."payslips" (ADD COLUMN|ADD CONSTRAINT|DROP CONSTRAINT) (.+);$/gm,
  )) {
    const op = alter[1];
    const rest = alter[2] ?? '';
    if (op === 'ADD COLUMN') {
      const name = /^"(\w+)"/.exec(rest)?.[1];
      if (name === undefined) throw new Error(`unparsed column: ${rest}`);
      shape.columns.push(name);
    } else if (op === 'ADD CONSTRAINT') {
      const name = /^"(\w+)" (.*)$/.exec(rest);
      if (!name) throw new Error(`unparsed constraint: ${rest}`);
      if (SQL_ONLY_CONSTRAINTS.includes(name[1] ?? '')) continue;
      const kind = kindOf(name[2] ?? '');
      shape.names[kind].push(sqlEntry(kind, name[1] ?? '', name[2] ?? ''));
    } else {
      const name = /^"(\w+)"$/.exec(rest)?.[1];
      if (name === undefined) throw new Error(`unparsed drop: ${rest}`);
      for (const list of Object.values(shape.names)) {
        const at = list.findIndex((entry) => entry.split(' ')[0] === name);
        if (at !== -1) list.splice(at, 1);
      }
    }
  }
  return shape;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    defaults: config.columns.filter((c) => c.hasDefault).map((c) => c.name),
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
  defaults: [...shape.defaults].sort(),
  names: {
    foreignKey: [...shape.names.foreignKey].sort(),
    unique: [...shape.names.unique].sort(),
    check: [...shape.names.check].sort(),
    index: [...shape.names.index].sort(),
  },
});

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

const inTx = inFixtureTx;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0650 + 0655 + 0660 and src/schema/payroll-runs.ts', () => {
  it('D1 payslips in Drizzle matches 0650, 0655 and 0660', () => {
    const sql = payslipsShape();
    expect(sorted(drizzleShape(payslips))).toEqual(sorted(sql));
    for (const name of [
      'document_id',
      'published_at',
      'published_by',
      'unpublished_at',
      'unpublish_reason',
    ]) {
      expect(sql.columns, name).toContain(name);
    }
    for (const name of [
      'payslips_document_fk',
      'payslips_published_by_user_fk',
      'payslips_published_check',
      'payslips_unpublished_check',
    ]) {
      expect(
        [...sql.names.foreignKey, ...sql.names.check].some((entry) => entry.split(' ')[0] === name),
        name,
      ).toBe(true);
    }
    expect(SQL_0655).toContain(
      `CHECK ("status" in ('draft', 'final', 'published', 'unpublished'))`,
    );
  });

  it('D2 a published payslip names who and when, an unpublished one why', async () => {
    const base = await createPayrollBase(app, { runStatus: 'locked' });
    const scope: Scope = { tenantId: base.tenantId, organizationId: base.organizationId };
    const other: Scope = { tenantId: base.tenantId, organizationId: randomUUID() };
    await inTx(app, other, (c) =>
      c.query(
        `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
         VALUES ($1, $2, $1, $3, $3, $3, false)`,
        [other.organizationId, scope.tenantId, `E-${other.organizationId}`],
      ),
    );
    const { userId } = base;
    const ids = { runId: base.runId! };
    const insertPayslip = (extra: {
      status?: string;
      publishedAt?: string | null;
      publishedBy?: string | null;
      unpublishedAt?: string | null;
      unpublishReason?: string | null;
      documentId?: string | null;
    }) =>
      inTx(app, scope, async (c) => {
        const emp = await c.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name)
           VALUES ($1, $2, $3, 'Rich Moneyworth') RETURNING id`,
          [scope.tenantId, scope.organizationId, `E-${randomUUID().slice(0, 8)}`],
        );
        const employeeId = emp.rows[0]!.id;
        return await c.query<{ id: string }>(
          `INSERT INTO app.payslips
             (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status,
              published_at, published_by, unpublished_at, unpublish_reason, document_id)
           VALUES ($1, $2, $3, $4, 100.00, 0.00, 100.00, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            ids.runId,
            employeeId,
            extra.status ?? 'final',
            extra.publishedAt ?? null,
            extra.publishedBy ?? null,
            extra.unpublishedAt ?? null,
            extra.unpublishReason ?? null,
            extra.documentId ?? null,
          ],
        );
      });

    const finalRow = await insertPayslip({});
    expect(typeof finalRow.rows[0]?.id).toBe('string');
    await expect(
      insertPayslip({ status: 'published', publishedAt: null, publishedBy: userId }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payslips_published_check' });
    await expect(
      insertPayslip({
        status: 'published',
        publishedAt: new Date().toISOString(),
        publishedBy: null,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payslips_published_check' });
    const publishedRow = await insertPayslip({
      status: 'published',
      publishedAt: new Date().toISOString(),
      publishedBy: userId,
    });
    expect(typeof publishedRow.rows[0]?.id).toBe('string');
    await expect(
      insertPayslip({
        status: 'unpublished',
        unpublishedAt: new Date().toISOString(),
        unpublishReason: null,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payslips_unpublished_check' });
    const unpublishedRow = await insertPayslip({
      status: 'unpublished',
      unpublishedAt: new Date().toISOString(),
      unpublishReason: 'Wrong month',
    });
    expect(typeof unpublishedRow.rows[0]?.id).toBe('string');
    await expect(insertPayslip({ status: 'paid' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'payslips_status_check',
    });

    const foreignDoc = await inTx(app, other, (c) =>
      c.query<{ id: string }>(
        `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
         VALUES ($1, $2, 'payslip', $3) RETURNING id`,
        [other.tenantId, other.organizationId, randomUUID()],
      ),
    );
    await expect(insertPayslip({ documentId: foreignDoc.rows[0]!.id })).rejects.toMatchObject({
      code: '23503',
      constraint: 'payslips_document_fk',
    });
  });
});
