// Integration test for migration 0234_users_invite_cancelled (PROD-U26): app.users.invite_cancelled_at is added, and a
// staff row a cancelled invitation closed before 0234 (audited `users.invite_cancelled` with removed 'closed' for the
// same ZITADEL user, and still inactive) gets the mark; anyone else is left unmarked. Running the backfill again
// changes nothing.
// Needs Docker: an unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/invite-cancelled-migration.test.ts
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

const TAG = '0234_users_invite_cancelled';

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
const ids = { closed: '', reused: '', deactivated: '', otherIdentity: '' };

async function asSystem<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'invite-cancelled-migration-test', true),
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

/** A staff user set to `status`, with a `users.invite_cancelled` event naming `zitadelUserId` (theirs by default). */
async function person(
  status: 'inactive' | 'invited',
  removed: 'closed' | null,
  zitadelUserId?: string,
): Promise<string> {
  const { userId } = await createStaffUser(pool, org);
  await asSystem(async (c) => {
    const own = await c.query<{ z: string }>(
      `UPDATE app.users SET status = $2 WHERE id = $1 RETURNING zitadel_user_id AS z`,
      [userId, status],
    );
    if (removed) {
      await c.query(
        `SELECT audit.record('users.invite_cancelled', 'users', $1, NULL, NULL, $2::jsonb)`,
        [
          userId,
          JSON.stringify({ userId, zitadelUserId: zitadelUserId ?? own.rows[0]!.z, removed }),
        ],
      );
    }
  });
  return userId;
}

async function marked(id: string): Promise<boolean> {
  const { rows } = await pool.query<{ marked: boolean }>(
    'SELECT invite_cancelled_at IS NOT NULL AS marked FROM app.users WHERE id = $1',
    [id],
  );
  return rows[0]!.marked;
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
  folder = await mkdtemp(join(tmpdir(), 'bos-before-0234-'));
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
  ids.closed = await person('inactive', 'closed');
  // Used again after the cancel (no longer inactive): not a cancelled invitation any more.
  ids.reused = await person('invited', 'closed');
  // Deactivated by an admin, never cancelled.
  ids.deactivated = await person('inactive', null);
  // The event names another ZITADEL user than the row holds.
  ids.otherIdentity = await person('inactive', 'closed', 'some-other-zitadel-user');
  await runMigrations(url, MIGRATIONS_FOLDER);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0234 invite_cancelled_at', () => {
  it('marks a still-inactive row a cancelled invitation closed before 0234', async () => {
    expect(await marked(ids.closed)).toBe(true);
  });

  it('leaves unmarked a row used again, a plain deactivation and an event about another identity', async () => {
    expect(await marked(ids.reused)).toBe(false);
    expect(await marked(ids.deactivated)).toBe(false);
    expect(await marked(ids.otherIdentity)).toBe(false);
  });

  it('changes nothing when the migration runs again', async () => {
    const sql = await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8');
    const { rows: before } = await pool.query(
      'SELECT id, invite_cancelled_at FROM app.users ORDER BY id',
    );
    const client = await pool.connect();
    try {
      for (const statement of sql.split('--> statement-breakpoint')) await client.query(statement);
    } finally {
      client.release();
    }
    const { rows: after } = await pool.query(
      'SELECT id, invite_cancelled_at FROM app.users ORDER BY id',
    );
    expect(after).toEqual(before);
  });
});
