// Integration test for migration 0866_document_templates_default_rows (unit C11) on a real postgres:16-alpine
// (Testcontainers, needs Docker).
// Run with: pnpm --filter @bos/db exec vitest run src/document-templates-migration.test.ts
//
// Every existing entity gets one published default quotation template on the layout it saved. The test drives the
// real SQL through the real runner:
//   1. migrate a fresh database up to the entry before 0866 only (the journal is cut there),
//   2. seed entities and their saved document styles as a live company holds them,
//   3. run the full runner, which applies 0866 to that populated database,
//   4. read the templates back, then execute the 0866 text a second time to prove it is idempotent.
// @bos/db cannot import @bos/contracts, so the expected blocks are not compared here (default-template-sql.test.ts
// in apps/api compares them with the contract constants).
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const MIGRATION_TAG = '0866_document_templates_default_rows';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface TemplateRow {
  tenant_id: string;
  organization_id: string;
  document_type: string;
  name: string;
  status: string;
  layout: string;
  is_default: boolean;
  created_by: string | null;
  published_at: Date | null;
  blocks: unknown;
}

type Code = 'E1' | 'E2' | 'E3' | 'E4';

let testDb: TestDatabase;
let owner: Pool;
let cutFolder: string;
const entities = {} as Record<Code, { tenantId: string; organizationId: string }>;
let after: TemplateRow[];
let again: TemplateRow[];

/** One transaction as the owner role, with the bos.* preamble the audit trigger needs (like withTx). */
async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    const preamble: Record<string, string> = {
      'bos.actor_kind': 'system',
      'bos.actor_id': 'document-templates-migration-test',
      'bos.correlation_id': randomUUID(),
      'bos.ip': '',
      'bos.user_agent': '',
    };
    for (const [key, value] of Object.entries(preamble)) {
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

async function seedEntity(c: PoolClient, code: Code): Promise<void> {
  const tenant = (
    await c.query<{ id: string }>('INSERT INTO app.tenants DEFAULT VALUES RETURNING id')
  ).rows[0]!.id;
  const org = await c.query<{ id: string }>(
    `INSERT INTO app.organizations (tenant_id, code, name, legal_name)
     VALUES ($1, $2, $2, $2 || ' Ltd') RETURNING id`,
    [tenant, code],
  );
  entities[code] = { tenantId: tenant, organizationId: org.rows[0]!.id };
}

async function saveStyle(
  c: PoolClient,
  code: Code,
  version: number,
  layout: string,
): Promise<void> {
  await c.query(
    `INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
     VALUES ($1, $2, 'document.style', $3, $4::jsonb)`,
    [
      entities[code].tenantId,
      entities[code].organizationId,
      version,
      JSON.stringify({ layout, primaryColour: '#1d4ed8' }),
    ],
  );
}

async function readTemplates(): Promise<TemplateRow[]> {
  const { rows } = await owner.query<TemplateRow>(
    `SELECT tenant_id, organization_id, document_type, name, status, layout, is_default, created_by,
            published_at, blocks
       FROM app.document_templates ORDER BY tenant_id, organization_id, created_at`,
  );
  return rows;
}

const rowsOf = (rows: TemplateRow[], code: Code) =>
  rows.filter(
    (r) =>
      r.tenant_id === entities[code].tenantId &&
      r.organization_id === entities[code].organizationId,
  );

/** The statements of one migration file, as drizzle splits them. */
async function statementsOf(tag: string): Promise<string[]> {
  const text = await readFile(join(MIGRATIONS_FOLDER, `${tag}.sql`), 'utf8');
  return text
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });

  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const target = journal.entries.findIndex((e) => e.tag === MIGRATION_TAG);
  expect(target, 'journal lists 0866').toBeGreaterThan(0);
  cutFolder = await mkdtemp(join(tmpdir(), 'bos-document-templates-'));
  await mkdir(join(cutFolder, 'meta'));
  const cut = journal.entries.slice(0, target);
  await writeFile(
    join(cutFolder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: cut }),
  );
  for (const entry of cut) {
    await copyFile(
      join(MIGRATIONS_FOLDER, `${entry.tag}.sql`),
      join(cutFolder, `${entry.tag}.sql`),
    );
  }
  await runMigrations(testDb.ownerUrl, cutFolder);

  await inTx(async (c) => {
    for (const code of ['E1', 'E2', 'E3', 'E4'] as const) await seedEntity(c, code);
    // E1 saved its style twice: the latest version (tinted) wins.
    await saveStyle(c, 'E1', 1, 'ledger');
    await saveStyle(c, 'E1', 2, 'tinted');
    // E2 never saved a style. E3 saved a layout that does not exist.
    await saveStyle(c, 'E3', 1, 'poster');
    // E4 already has a default quotation template.
    await c.query(
      `INSERT INTO app.document_templates
         (tenant_id, organization_id, document_type, name, status, layout, is_default, published_at)
       VALUES ($1, $2, 'quotation', 'Own default', 'published', 'ledger', true, now())`,
      [entities.E4.tenantId, entities.E4.organizationId],
    );
  });

  await runMigrations(testDb.ownerUrl);
  after = await readTemplates();
  await inTx(async (c) => {
    for (const statement of await statementsOf(MIGRATION_TAG)) await c.query(statement);
  });
  again = await readTemplates();
}, 300_000);

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
  if (cutFolder) await rm(cutFolder, { recursive: true, force: true });
});

describe('0866_document_templates_default_rows on real Postgres', () => {
  it('gives each entity one published default quotation template on its saved layout', () => {
    const e1 = rowsOf(after, 'E1');
    expect(e1).toHaveLength(1);
    expect(e1[0]).toMatchObject({
      document_type: 'quotation',
      name: 'Standard quotation',
      status: 'published',
      is_default: true,
      layout: 'tinted',
      created_by: null,
    });
    expect(e1[0]?.published_at).not.toBeNull();
    expect(Array.isArray(e1[0]?.blocks)).toBe(true);
    expect(rowsOf(after, 'E2')).toHaveLength(1);
    expect(rowsOf(after, 'E2')[0]?.layout).toBe('banded');
  });

  it('falls back to banded for an unknown saved layout', () => {
    expect(rowsOf(after, 'E3').map((r) => r.layout)).toEqual(['banded']);
  });

  it('does not add a second default', () => {
    const e4 = rowsOf(after, 'E4');
    expect(e4).toHaveLength(1);
    expect(e4[0]).toMatchObject({ name: 'Own default', layout: 'ledger', is_default: true });
  });

  it('is idempotent', () => {
    expect(again).toHaveLength(after.length);
  });
});
