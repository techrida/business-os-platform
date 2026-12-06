// Migration 0861 (C09, US-126) on real Postgres: an entity still on the seeded v1 quotation_version route gets the
// non-standard-terms route as its next published version (v1 retired, unchanged), audited as system:migration-0861;
// an entity whose admin changed the route, and every other workflow, are untouched; running the SQL again changes
// nothing; and 0860's terms-facts columns read as defaults on old rows.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb } from './client.js';
import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const ACTOR = 'system:migration-0861';
const SQL_FILE = join(MIGRATIONS_FOLDER, '0861_quotation_route_extra_triggers.sql');

/** The quotation route the seed published as v1 (0861 `v_old`). */
const V1 = {
  documentType: 'quotation_version',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: accountant checks the quotation',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Base route: finance approves' },
  ],
  rules: [
    {
      id: 'management',
      when: {
        any: [
          { field: 'amountNpr', op: 'gt', value: '100000' },
          { field: 'discountApprovalRequired', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval: above 1,00,000 NPR or a discount above 12% ({effectiveDiscountPct}%)',
      },
      position: 'end',
      reason: 'Amount over NPR 1,00,000 or discount above 12%',
    },
    {
      id: 'over-10-lakh',
      when: { field: 'amountNpr', op: 'gt', value: '1000000' },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the NPR amount exceeds 10,00,000',
      },
      position: 'end',
      reason: 'Amount over NPR 10,00,000',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/** 0861 `v_new`: V1 with non-standard terms in the management rule and both management reasons reworded. */
const V_NEW = {
  ...V1,
  rules: [
    {
      ...V1.rules[0]!,
      when: {
        any: [
          { field: 'amountNpr', op: 'gt', value: '100000' },
          { field: 'discountApprovalRequired', op: 'eq', value: true },
          { field: 'nonStandardTerms', op: 'eq', value: true },
        ],
      },
      add: {
        ...V1.rules[0]!.add,
        reason:
          'Management approval: above 1,00,000 NPR, a discount above 12% ({effectiveDiscountPct}%) or non-standard terms',
      },
      reason: 'Amount over NPR 1,00,000, discount above 12% or terms are non-standard',
    },
    V1.rules[1]!,
  ],
};

const TAX_INVOICE = {
  documentType: 'tax_invoice',
  steps: [{ id: 'finance', kind: 'role', role: 'finance', reason: 'Finance approves' }],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
});

afterAll(async () => {
  await testDb?.drop();
});

function ownerUrl(): string {
  return testDb.ownerUrl;
}

/** Migrates to the last migration before 0861: the journal is cut by file number. */
async function migrateBefore0861(url: string): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-pre-0861-'));
  try {
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.filter((e) => Number(e.tag.slice(0, 4)) < 861);
    writeFileSync(journalPath, JSON.stringify(journal));
    const { db, close } = createDb(url, { max: 1 });
    try {
      await migrate(db, { migrationsFolder: folder });
    } finally {
      await close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function inTx<T>(
  pool: Pool,
  scope: { tenantId: string; organizationId: string },
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const settings: Record<string, string> = {
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'quotation-route-extra-triggers-migration-test',
      'bos.correlation_id': randomUUID(),
      'bos.ip': '',
      'bos.user_agent': '',
    };
    for (const [key, value] of Object.entries(settings)) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

/** A workflow with its versions in order; the last one is published and current, the earlier ones retired. */
async function seedWorkflow(
  pool: Pool,
  t: { tenantId: string; organizationId: string },
  key: string,
  specs: unknown[],
): Promise<string> {
  return inTx(pool, t, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, $3, $3) RETURNING id`,
      [t.tenantId, t.organizationId, key],
    );
    const definitionId = rows[0]!.id;
    let current = '';
    for (const [i, spec] of specs.entries()) {
      const last = i === specs.length - 1;
      const v = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_versions
           (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, now(), NULL) RETURNING id`,
        [
          t.tenantId,
          t.organizationId,
          definitionId,
          i + 1,
          last ? 'published' : 'retired',
          JSON.stringify(spec),
        ],
      );
      current = v.rows[0]!.id;
    }
    await c.query('UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2', [
      current,
      definitionId,
    ]);
    return definitionId;
  });
}

interface VersionRow {
  version: number;
  status: string;
  spec: { steps: unknown[]; rules: { id: string }[] };
  current: boolean;
}

async function versionsOf(pool: Pool, definitionId: string): Promise<VersionRow[]> {
  const { rows } = await pool.query<VersionRow>(
    `SELECT v.version, v.status, v.spec, (d.current_version_id = v.id) AS current
     FROM app.workflow_versions v JOIN app.workflow_definitions d ON d.id = v.definition_id
     WHERE v.definition_id = $1 ORDER BY v.version`,
    [definitionId],
  );
  return rows;
}

/** The migration's statements, run again in one transaction as the migrator runs them. */
async function rerun0861(pool: Pool): Promise<void> {
  const statements = readFileSync(SQL_FILE, 'utf8').split('--> statement-breakpoint');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const statement of statements) await c.query(statement);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

describe('0861 quotation route extra triggers', () => {
  let pool: Pool;
  let a: { tenantId: string; organizationId: string };
  let aQuotation: string;
  let aInvoice: string;
  let bQuotation: string;
  const edited = {
    ...V1,
    steps: [{ id: 'finance', kind: 'role', role: 'finance', reason: 'Our own route' }],
  };

  beforeAll(async () => {
    const url = ownerUrl();
    await migrateBefore0861(url);
    pool = new Pool({ connectionString: url, max: 2 });
    // A: the seeded v1 quotation route, and a tax invoice route.
    a = await createTenantWithEntity(pool);
    aQuotation = await seedWorkflow(pool, a, 'quotation_version', [V1]);
    aInvoice = await seedWorkflow(pool, a, 'tax_invoice', [TAX_INVOICE]);
    // B: an admin already published their own quotation route as v2.
    const b = await createTenantWithEntity(pool);
    bQuotation = await seedWorkflow(pool, b, 'quotation_version', [V1, edited]);
    await runMigrations(url);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('M1 an entity on the seeded route gets v_new as the next published version', async () => {
    const versions = await versionsOf(pool, aQuotation);
    expect(versions.map((v) => [v.version, v.status, v.current])).toEqual([
      [1, 'retired', false],
      [2, 'published', true],
    ]);
    // v1 is frozen as it was: requests opened under it keep routing by it.
    expect(versions[0]!.spec).toEqual(V1);
    expect(versions[1]!.spec).toEqual(V_NEW);
    const audited = await pool.query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id FROM audit.audit_events
       WHERE actor_id = $1 AND entity_type IN ('workflow_versions', 'workflow_definitions')`,
      [ACTOR],
    );
    expect(audited.rows.map((r) => r.tenant_id)).toEqual([a.tenantId]);
  });

  it('M2 an edited route and other workflows are untouched', async () => {
    const b = await versionsOf(pool, bQuotation);
    expect(b.map((v) => [v.version, v.status, v.current])).toEqual([
      [1, 'retired', false],
      [2, 'published', true],
    ]);
    expect(b[1]!.spec).toEqual(edited);
    const invoice = await versionsOf(pool, aInvoice);
    expect(invoice.map((v) => [v.version, v.status])).toEqual([[1, 'published']]);
    expect(invoice[0]!.spec).toEqual(TAX_INVOICE);
  });

  it("M3 running it again changes nothing; 0860 columns default for old rows", async () => {
    await rerun0861(pool);
    expect((await versionsOf(pool, aQuotation)).map((v) => [v.version, v.status])).toEqual([
      [1, 'retired'],
      [2, 'published'],
    ]);
    expect((await versionsOf(pool, bQuotation)).map((v) => v.version)).toEqual([1, 2]);
    const { rows } = await pool.query<{
      column_name: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT column_name, is_nullable, column_default FROM information_schema.columns
       WHERE table_schema = 'app' AND table_name = 'quotation_versions'
         AND column_name IN ('non_standard_terms', 'non_standard_terms_note', 'terms_deviation')
       ORDER BY column_name`,
    );
    expect(rows).toEqual([
      { column_name: 'non_standard_terms', is_nullable: 'NO', column_default: 'false' },
      { column_name: 'non_standard_terms_note', is_nullable: 'YES', column_default: null },
      { column_name: 'terms_deviation', is_nullable: 'YES', column_default: null },
    ]);
  });
});
