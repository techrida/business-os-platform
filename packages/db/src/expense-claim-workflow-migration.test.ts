import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0441_expense_claim_workflow';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

let testDb: TestDatabase;
let pool: Pool;
let folder: string;
let sql0441: string[];
let withWorkflows: TenantWithEntity;
let withoutWorkflows: TenantWithEntity;

async function writeAs<T>(
  org: TenantWithEntity,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'expense-claim-workflow-migration-test'],
      ['bos.correlation_id', randomUUID()],
      ['bos.tenant_id', org.tenantId],
      ['bos.organization_id', org.organizationId],
    ]) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function expenseClaimRows(org: TenantWithEntity) {
  const { rows } = await pool.query<{
    key: string;
    name: string;
    document_type: string;
    version: number | null;
    status: string | null;
    spec: unknown;
  }>(
    `SELECT wd.key, wd.name, wd.document_type, wv.version, wv.status, wv.spec
       FROM app.workflow_definitions wd
       LEFT JOIN app.workflow_versions wv ON wv.id = wd.current_version_id
      WHERE wd.tenant_id = $1 AND wd.organization_id = $2
        AND (wd.key = 'expense_claim' OR wd.document_type = 'expense_claim')
      ORDER BY wd.key`,
    [org.tenantId, org.organizationId],
  );
  return rows;
}

/** Runs every statement of 0441 again in one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0441) await client.query(statement);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0441-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }

  testDb = await createTestDatabase({ migrated: false });
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  await runMigrations(testDb.ownerUrl, folder);

  withWorkflows = await createTenantWithEntity(pool);
  withoutWorkflows = await createTenantWithEntity(pool);
  await writeAs(withWorkflows, (client) =>
    client.query(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, 'timesheet_entry', 'Timesheet entry', 'timesheet_entry')`,
      [withWorkflows.tenantId, withWorkflows.organizationId],
    ),
  );

  sql0441 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8'))
    .split('--> statement-breakpoint')
    .filter((statement) => statement.trim().length > 0);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, index + 1) }),
  );
  await copyFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), join(folder, `${TAG}.sql`));
  await runMigrations(testDb.ownerUrl, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0441 expense claim workflow', () => {
  it('S1 publishes v1 once, only where workflows exist', async () => {
    const seeded = await expenseClaimRows(withWorkflows);
    expect(seeded).toHaveLength(1);
    expect(seeded[0]).toMatchObject({
      key: 'expense_claim',
      name: 'Expense claim',
      document_type: 'expense_claim',
      version: 1,
      status: 'published',
      spec: {
        documentType: 'expense_claim',
        distinctApprovers: true,
        steps: [
          { id: 'line_manager', kind: 'fact_user', fact: 'lineManagerUserId' },
          { id: 'accountant', kind: 'role', role: 'accountant' },
          { id: 'finance', kind: 'role', role: 'finance' },
        ],
      },
    });
    expect(await expenseClaimRows(withoutWorkflows)).toEqual([]);

    const before = await expenseClaimRows(withWorkflows);
    await runAgain();
    await runAgain();
    expect(await expenseClaimRows(withWorkflows)).toEqual(before);
    expect(await expenseClaimRows(withoutWorkflows)).toEqual([]);
    await runMigrations(testDb.ownerUrl, folder);
    expect(await expenseClaimRows(withWorkflows)).toEqual(before);
  });
});
