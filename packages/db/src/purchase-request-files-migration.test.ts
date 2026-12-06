// Integration test for migrations 0700, 0701 and 0702 (unit S01): the purchase request files table and its two
// checks, the repair of project ids that name no project followed by the FK purchase_requests_project_fk, and the
// emergency review workflow for every entity that has a purchase request workflow and none.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/purchase-request-files-migration.test.ts
//
// The database is migrated up to the migration before 0700, one entity is given two requests and a purchase request
// workflow, then the real runner applies 0700 to 0702 and nothing after them. Writes set the bos.* audit settings
// the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DatabaseError, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  createCostCenter,
  createDepartment,
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0700_purchase_request_attachments';
const LAST_TAG = '0702_emergency_review_workflow_all';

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
let sql0702: string[];

let org: TenantWithEntity;
let userId: string;
/** A request whose project_id names no project. */
let r1: string;
let r1ProjectId: string;
/** A request without a project. */
let r2: string;

/** One transaction as bos_owner with the audit settings the row triggers need. */
async function writeAs<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'purchase-request-files-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.tenant_id', $2, true),
              set_config('bos.organization_id', $3, true)`,
      [randomUUID(), org.tenantId, org.organizationId],
    );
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

async function insertRequest(
  client: PoolClient,
  departmentId: string,
  costCenterId: string,
  projectId: string | null,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO app.purchase_requests
       (tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id,
        justification, required_by, budget_code, project_id)
     VALUES ($1, $2, 'goods', $3, $4, $5, 'Migration test', '2027-01-31', 'B-1', $6)
     RETURNING id`,
    [org.tenantId, org.organizationId, departmentId, userId, costCenterId, projectId],
  );
  return rows[0]!.id;
}

async function insertDocument(client: PoolClient, ownerId: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
     VALUES ($1, $2, 'purchase_request', $3) RETURNING id`,
    [org.tenantId, org.organizationId, ownerId],
  );
  return rows[0]!.id;
}

async function insertAttachment(
  client: PoolClient,
  documentId: string,
  kind: string,
  share: boolean,
): Promise<void> {
  await client.query(
    `INSERT INTO app.purchase_request_attachments
       (tenant_id, organization_id, purchase_request_id, document_id, kind, share_with_vendors, added_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [org.tenantId, org.organizationId, r2, documentId, kind, share, userId],
  );
}

/** The SQLSTATE and constraint a write is refused with. */
async function refusal(
  fn: () => Promise<unknown>,
): Promise<{ code: string | undefined; constraint: string | undefined }> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof DatabaseError) return { code: error.code, constraint: error.constraint };
    throw error;
  }
  throw new Error('expected the write to be refused');
}

async function reviewDefinitions(): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM app.workflow_definitions WHERE key = 'emergency_review'`,
  );
  return Number(rows[0]?.n);
}

/** Runs every statement of 0702 again as one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0702) await client.query(statement);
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
  const last = journal.entries.findIndex((entry) => entry.tag === LAST_TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);
  expect(last, `${LAST_TAG} comes after ${TAG}`).toBe(index + 2);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0700-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  sql0702 = (await readFile(join(MIGRATIONS_FOLDER, `${LAST_TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  testDb = await createTestDatabase({ migrated: false });
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  await runMigrations(testDb.ownerUrl, folder);

  org = await createTenantWithEntity(pool);
  const { departmentId } = await createDepartment(pool, org);
  const { costCenterId } = await createCostCenter(pool, org);
  ({ userId } = await createStaffUser(pool, { ...org, departmentId }));
  r1ProjectId = randomUUID();
  await writeAs(async (client) => {
    r1 = await insertRequest(client, departmentId, costCenterId, r1ProjectId);
    r2 = await insertRequest(client, departmentId, costCenterId, null);
    await client.query(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, 'purchase_request', 'Purchase request approval', 'purchase_request')`,
      [org.tenantId, org.organizationId],
    );
  });

  // Extend the before folder through 0702 only: a later migration must not move what these tests count.
  const through = journal.entries.slice(0, last + 1);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: through }),
  );
  for (const entry of through.slice(index)) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  await runMigrations(testDb.ownerUrl, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0700 purchase_request_attachments', () => {
  it('refuses emergency evidence shared with vendors', async () => {
    const result = await refusal(() =>
      writeAs(async (client) => {
        const documentId = await insertDocument(client, r2);
        await insertAttachment(client, documentId, 'emergency_evidence', true);
      }),
    );
    expect(result).toEqual({
      code: '23514',
      constraint: 'purchase_request_attachments_emergency_share_check',
    });
  });

  it('refuses an unknown kind and the same document twice', async () => {
    expect(
      await refusal(() =>
        writeAs(async (client) => {
          const documentId = await insertDocument(client, r2);
          await insertAttachment(client, documentId, 'photo', false);
        }),
      ),
    ).toEqual({ code: '23514', constraint: 'purchase_request_attachments_kind_check' });

    expect(
      await refusal(() =>
        writeAs(async (client) => {
          const documentId = await insertDocument(client, r2);
          await insertAttachment(client, documentId, 'other', false);
          await insertAttachment(client, documentId, 'specification', true);
        }),
      ),
    ).toEqual({
      code: '23505',
      constraint: 'purchase_request_attachments_tenant_pr_document_unique',
    });
  });
});

describe('0701 project link', () => {
  it('sets a project id that names no project to null, audited as system:migration-0701', async () => {
    const { rows } = await pool.query<{ project_id: string | null }>(
      'SELECT project_id FROM app.purchase_requests WHERE id = $1',
      [r1],
    );
    expect(rows).toEqual([{ project_id: null }]);

    const audit = await pool.query<{ before_project: string | null; actor_id: string }>(
      `SELECT before ->> 'project_id' AS before_project, actor_id FROM audit.audit_events
        WHERE action = 'purchase_requests.update' AND entity_id::text = $1`,
      [r1],
    );
    expect(audit.rows).toEqual([
      { before_project: r1ProjectId, actor_id: 'system:migration-0701' },
    ]);
  });

  it('leaves a request without a project alone and adds the FK', async () => {
    const audit = await pool.query(
      `SELECT 1 FROM audit.audit_events
        WHERE action = 'purchase_requests.update' AND entity_id::text = $1
          AND actor_id = 'system:migration-0701'`,
      [r2],
    );
    expect(audit.rowCount).toBe(0);

    const constraint = await pool.query(
      `SELECT 1 FROM pg_constraint WHERE conname = 'purchase_requests_project_fk' AND contype = 'f'`,
    );
    expect(constraint.rowCount).toBe(1);

    expect(
      await refusal(() =>
        writeAs((client) =>
          client.query('UPDATE app.purchase_requests SET project_id = $1 WHERE id = $2', [
            randomUUID(),
            r2,
          ]),
        ),
      ),
    ).toEqual({ code: '23503', constraint: 'purchase_requests_project_fk' });
  });
});

describe('0702 emergency review for every entity', () => {
  it('publishes v1 where the entity has a purchase request workflow and no review', async () => {
    const { rows } = await pool.query<{
      id: string;
      version: number;
      status: string;
    }>(
      `SELECT wd.id, wv.version, wv.status FROM app.workflow_definitions wd
         JOIN app.workflow_versions wv ON wv.id = wd.current_version_id
        WHERE wd.tenant_id = $1 AND wd.organization_id = $2 AND wd.key = 'emergency_review'`,
      [org.tenantId, org.organizationId],
    );
    expect(rows).toEqual([{ id: expect.any(String) as unknown, version: 1, status: 'published' }]);

    const audit = await pool.query<{ actor_id: string }>(
      `SELECT actor_id FROM audit.audit_events
        WHERE entity_type = 'workflow_definitions' AND action = 'workflow_definitions.insert'
          AND entity_id::text = $1`,
      [rows[0]!.id],
    );
    expect(audit.rows).toEqual([{ actor_id: 'system:migration-0702' }]);
  });

  it('running 0702 again changes nothing', async () => {
    const before = await reviewDefinitions();
    expect(before).toBe(1);
    await runAgain();
    expect(await reviewDefinitions()).toBe(before);
  });
});
