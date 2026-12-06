// Integration test for migration 0303 (unit X-W04): approval group members gain an optional window (valid_from,
// valid_to), delegations gain a required reason (existing rows read 'Not recorded'), and approval requests gain the
// eligible snapshot. Needs Docker: a database of its own, copied from the unmigrated template of the shared test
// cluster (testing/vitest-global-setup.ts). Run with:
//   pnpm --filter @bos/db exec vitest run src/approval-groups-delegations-migration.test.ts
//
// The database is migrated with the real SQL up to the migration before 0303, seeded the old way, then migrated with
// the real runner through 0303 only.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0303_approval_groups_delegations';
const SNAPSHOT = { title: 'Memo before 0303', lines: [1, 2] };

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

let testDb: TestDatabase;
let owner: Pool;
const folders: string[] = [];
let tenant: TenantWithEntity;
let delegationId: string;
let memberId: string;
let requestId: string;

/** One transaction as bos_owner with the audit settings the triggers demand. */
async function writeAs<T>(
  org: TenantWithEntity,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'approval-groups-delegations-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.organization_id', $2, true)`,
      [randomUUID(), org.organizationId],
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

/** A migrations folder holding the journal's entries up to `end` (exclusive), as the real runner reads it. */
async function folderOf(
  journal: { entries: JournalEntry[] },
  end: number,
  name: string,
): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), `bos-${name}-`));
  folders.push(folder);
  await mkdir(join(folder, 'meta'));
  const entries = journal.entries.slice(0, end);
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  return folder;
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  const ownerUrl = testDb.ownerUrl;
  owner = new Pool({ connectionString: ownerUrl, max: 2 });

  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);
  const beforeFolder = await folderOf(journal, index, 'before-0303');
  const throughFolder = await folderOf(journal, index + 1, 'through-0303');
  await runMigrations(ownerUrl, beforeFolder);

  tenant = await createTenantWithEntity(owner);
  await writeAs(tenant, async (c) => {
    const scope = [tenant.tenantId, tenant.organizationId];
    const delegation = await c.query<{ id: string }>(
      `INSERT INTO app.delegations
         (tenant_id, organization_id, from_user_id, to_user_id, starts_at, ends_at, created_by)
       VALUES ($1, $2, $3, $4, '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z', $5) RETURNING id`,
      [...scope, randomUUID(), randomUUID(), randomUUID()],
    );
    delegationId = delegation.rows[0]!.id;
    const group = await c.query<{ id: string }>(
      `INSERT INTO app.approval_groups (tenant_id, organization_id, key, name)
       VALUES ($1, $2, 'panel', 'Panel') RETURNING id`,
      scope,
    );
    const member = await c.query<{ id: string }>(
      `INSERT INTO app.approval_group_members (tenant_id, organization_id, group_id, user_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [...scope, group.rows[0]!.id, randomUUID()],
    );
    memberId = member.rows[0]!.id;
    const definition = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, 'memo', 'Memo', 'test_memo') RETURNING id`,
      scope,
    );
    const version = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, spec)
       VALUES ($1, $2, $3, 1, '{}') RETURNING id`,
      [...scope, definition.rows[0]!.id],
    );
    const request = await c.query<{ id: string }>(
      `INSERT INTO app.approval_requests
         (tenant_id, organization_id, definition_id, workflow_version_id, document_type, document_id,
          document_number, title, snapshot, snapshot_sha256, facts, requester_user_id, sod_user_ids, status,
          current_seq)
       VALUES ($1, $2, $3, $4, 'test_memo', $5, 'MEMO-1', 'Memo', $6, sha256('x'), '{}', $7, '{}', 'pending', 1)
       RETURNING id`,
      [
        ...scope,
        definition.rows[0]!.id,
        version.rows[0]!.id,
        randomUUID(),
        JSON.stringify(SNAPSHOT),
        randomUUID(),
      ],
    );
    requestId = request.rows[0]!.id;
  });

  // The real runner now applies 0303 and nothing after it.
  await runMigrations(ownerUrl, throughFolder);
}, 180_000);

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe('0303 approval groups and delegations', () => {
  it('D1 adds the two window columns and the eligible snapshot as nullable', async () => {
    const { rows } = await owner.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
    }>(
      `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'app'
          AND ((table_name = 'approval_group_members' AND column_name IN ('valid_from', 'valid_to'))
            OR (table_name = 'approval_requests' AND column_name = 'eligible_snapshot'))
        ORDER BY table_name, column_name`,
    );
    expect(rows).toEqual([
      {
        table_name: 'approval_group_members',
        column_name: 'valid_from',
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
      },
      {
        table_name: 'approval_group_members',
        column_name: 'valid_to',
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
      },
      {
        table_name: 'approval_requests',
        column_name: 'eligible_snapshot',
        data_type: 'jsonb',
        is_nullable: 'YES',
      },
    ]);
  });

  it('D2 gives an existing delegation the reason Not recorded and leaves no default', async () => {
    const { rows } = await owner.query<{ reason: string }>(
      'SELECT reason FROM app.delegations WHERE id = $1',
      [delegationId],
    );
    expect(rows).toEqual([{ reason: 'Not recorded' }]);
    const column = await owner.query<{ column_default: string | null; is_nullable: string }>(
      `SELECT column_default, is_nullable FROM information_schema.columns
        WHERE table_schema = 'app' AND table_name = 'delegations' AND column_name = 'reason'`,
    );
    expect(column.rows).toEqual([{ column_default: null, is_nullable: 'NO' }]);
  });

  it('D3 refuses a blank reason and a window that ends before it starts', async () => {
    await expect(
      writeAs(tenant, (c) =>
        c.query(
          `INSERT INTO app.delegations
             (tenant_id, organization_id, from_user_id, to_user_id, starts_at, ends_at, created_by, reason)
           VALUES ($1, $2, $3, $4, '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z', $5, '  ')`,
          [tenant.tenantId, tenant.organizationId, randomUUID(), randomUUID(), randomUUID()],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'delegations_reason_check' });
    await expect(
      writeAs(tenant, (c) =>
        c.query(
          `UPDATE app.approval_group_members
              SET valid_from = '2026-11-10T00:00:00Z', valid_to = '2026-11-09T00:00:00Z'
            WHERE id = $1`,
          [memberId],
        ),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'approval_group_members_valid_window_check',
    });
  });

  it('D4 keeps the existing member and request rows as they were', async () => {
    const member = await owner.query<{ valid_from: Date | null; valid_to: Date | null }>(
      'SELECT valid_from, valid_to FROM app.approval_group_members WHERE id = $1',
      [memberId],
    );
    expect(member.rows).toEqual([{ valid_from: null, valid_to: null }]);
    const request = await owner.query<{ eligible_snapshot: unknown; snapshot: unknown }>(
      'SELECT eligible_snapshot, snapshot FROM app.approval_requests WHERE id = $1',
      [requestId],
    );
    expect(request.rows).toEqual([{ eligible_snapshot: null, snapshot: SNAPSHOT }]);
  });
});
