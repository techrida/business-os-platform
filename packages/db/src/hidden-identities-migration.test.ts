// Integration test for migration 0235_users_hidden (PROD-U29): app.users.hidden_reason and
// app.idp_orgs.first_instance_admin_id are added, and a row the sync mirrored from a ZITADEL service (machine) user before
// 0235 (a name from ZITADEL but no email, and no request ever recorded) is hidden as a service account, whatever its
// status; a person is never hidden. The change is row-audited, and running the migration again changes nothing.
// Needs Docker: an unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/hidden-identities-migration.test.ts
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0235_users_hidden';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let folder: string;
let org: TenantWithEntity;
const ids = {
  loginClient: '',
  retiredBootstrap: '',
  firstRequest: '',
  person: '',
  signedInMachineLike: '',
};

async function asSystem<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'hidden-identities-migration-test', true),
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

/** A staff row with these mirrored columns, as the sync or the first request left it. */
async function row(
  email: string | null,
  displayName: string | null,
  status: 'active' | 'inactive',
  signedIn = false,
): Promise<string> {
  const { userId } = await createStaffUser(pool, org);
  await asSystem((c) =>
    c.query(
      `UPDATE app.users SET email = $2, display_name = $3, status = $4,
              last_active_at = CASE WHEN $5::boolean THEN now() END
        WHERE id = $1`,
      [userId, email, displayName, status, signedIn],
    ),
  );
  return userId;
}

async function hiddenReason(id: string): Promise<string | null> {
  const { rows } = await pool.query<{ reason: string | null }>(
    'SELECT hidden_reason AS reason FROM app.users WHERE id = $1',
    [id],
  );
  return rows[0]!.reason;
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });

  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);
  folder = await mkdtemp(join(tmpdir(), 'bos-before-0235-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  await runMigrations(url, folder);

  org = await createTenantWithEntity(pool);
  ids.loginClient = await row(null, 'Automatically Initialized IAM_LOGIN_CLIENT', 'active');
  // bos-bootstrap-sa, deactivated by finalize: no reconcile pass reaches an inactive row.
  ids.retiredBootstrap = await row(null, 'BOS bootstrap service account', 'inactive');
  // A person's first request before the sync filled them in: no email and no name yet.
  ids.firstRequest = await row(null, null, 'active', true);
  ids.person = await row('joshna@techrida.test', 'Joshna', 'active');
  // No email, but a request was recorded: a person, whatever else the row says.
  ids.signedInMachineLike = await row(null, 'Odd Row', 'active', true);
  await runMigrations(url, MIGRATIONS_FOLDER);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0235 hidden_reason', () => {
  it('hides the rows mirrored from service users, active or not', async () => {
    expect(await hiddenReason(ids.loginClient)).toBe('service_account');
    expect(await hiddenReason(ids.retiredBootstrap)).toBe('service_account');
  });

  it('never hides a person: a first request not yet synced, a named person, a row with a request', async () => {
    expect(await hiddenReason(ids.firstRequest)).toBeNull();
    expect(await hiddenReason(ids.person)).toBeNull();
    expect(await hiddenReason(ids.signedInMachineLike)).toBeNull();
  });

  it('records the change in the row audit trail as the migration', async () => {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.audit_events
        WHERE entity_type = 'users' AND entity_id = $1 AND actor_id = 'system:migration-0235'`,
      [ids.loginClient],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('adds the first-instance admin column to idp_orgs, empty', async () => {
    const { rows } = await pool.query<{ id: string | null }>(
      'SELECT first_instance_admin_id AS id FROM app.idp_orgs WHERE id = $1',
      [org.idpOrgId],
    );
    expect(rows).toEqual([{ id: null }]);
  });

  it('refuses a reason it does not know', async () => {
    await expect(
      asSystem((c) =>
        c.query(`UPDATE app.users SET hidden_reason = 'other' WHERE id = $1`, [ids.person]),
      ),
    ).rejects.toThrow(/users_hidden_reason_check/);
  });

  it('changes nothing when the migration runs again', async () => {
    const sql = await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8');
    const read = () =>
      pool.query('SELECT id, hidden_reason, updated_at FROM app.users ORDER BY id');
    const { rows: before } = await read();
    const client = await pool.connect();
    try {
      for (const statement of sql.split('--> statement-breakpoint')) await client.query(statement);
    } finally {
      client.release();
    }
    const { rows: after } = await read();
    expect(after).toEqual(before);
  });
});
