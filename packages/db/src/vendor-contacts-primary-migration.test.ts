// Integration test for migration 0705_vendor_contacts_primary_backfill (unit S02): every vendor that has contacts
// and no primary one gets its oldest contact (created_at, then id) as primary, audited as system:migration-0705.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/vendor-contacts-primary-migration.test.ts
//
// The database is migrated up to the migration before 0705, three vendors are given contacts, then the real runner
// applies 0705 and nothing after it. Writes set the bos.* audit settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0705_vendor_contacts_primary_backfill';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

interface ContactState {
  is_primary: boolean;
  version: number;
}

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let folder: string;
let sql0705: string[];

let org: TenantWithEntity;
/** V1: contacts A (older) and B, none primary. */
let v1: string;
/** V2: contacts C and D, D primary. */
let v2: string;
/** V3: no contact. */
let v3: string;
const ids = { a: '', b: '', c: '', d: '' };

/** One transaction as bos_owner with the audit settings the vendor triggers need. */
async function writeAs<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'vendor-contacts-primary-migration-test', true),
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

async function addVendor(createdBy: string, legalName: string): Promise<string> {
  const vendor = await createParty(pool, { tenantId: org.tenantId, kind: 'vendor' });
  await writeAs((client) =>
    client.query(
      `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, country, created_by)
       VALUES ($1, $2, $3, 'foreign', 'US', $4)`,
      [vendor.partyId, org.tenantId, legalName, createdBy],
    ),
  );
  return vendor.partyId;
}

async function addContact(
  vendorId: string,
  name: string,
  createdAt: string,
  isPrimary: boolean,
): Promise<string> {
  return writeAs(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.vendor_contacts (tenant_id, vendor_id, full_name, is_primary, created_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [org.tenantId, vendorId, name, isPrimary, createdAt],
    );
    return rows[0]!.id;
  });
}

async function contact(id: string): Promise<ContactState> {
  const { rows } = await pool.query<ContactState>(
    'SELECT is_primary, version FROM app.vendor_contacts WHERE id = $1',
    [id],
  );
  return rows[0]!;
}

/** The migration's audit rows of the vendor_contacts rows `entityIds`. */
async function migrationAudit(
  entityIds: readonly string[],
): Promise<{ action: string; entity_id: string; actor_id: string }[]> {
  const { rows } = await pool.query<{ action: string; entity_id: string; actor_id: string }>(
    `SELECT action, entity_id::text AS entity_id, actor_id FROM audit.audit_events
      WHERE tenant_id = $1 AND entity_type = 'vendor_contacts' AND entity_id::text = ANY($2::text[])
        AND actor_id = 'system:migration-0705'
      ORDER BY occurred_at, id`,
    [org.tenantId, entityIds],
  );
  return rows;
}

/** Runs every statement of 0705 again as one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0705) await client.query(statement);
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

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0705-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  sql0705 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, folder);

  org = await createTenantWithEntity(pool);
  const { userId } = await createStaffUser(pool, {
    tenantId: org.tenantId,
    organizationId: org.organizationId,
    idpOrgId: org.idpOrgId,
  });
  v1 = await addVendor(userId, 'Vendor One');
  v2 = await addVendor(userId, 'Vendor Two');
  v3 = await addVendor(userId, 'Vendor Three');
  ids.a = await addContact(v1, 'A', '2026-01-01T00:00:00Z', false);
  ids.b = await addContact(v1, 'B', '2026-02-01T00:00:00Z', false);
  ids.c = await addContact(v2, 'C', '2026-01-01T00:00:00Z', false);
  ids.d = await addContact(v2, 'D', '2026-02-01T00:00:00Z', true);

  // Extend the before folder through 0705 only, and let the real runner apply it.
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, index + 1) }),
  );
  await copyFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), join(folder, `${TAG}.sql`));
  await runMigrations(url, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0705 primary contact back-fill', () => {
  it('makes the oldest contact primary where a vendor has none, as system:migration-0705', async () => {
    expect(await contact(ids.a)).toEqual({ is_primary: true, version: 2 });
    expect(await contact(ids.b)).toEqual({ is_primary: false, version: 1 });
    expect(await migrationAudit([ids.a, ids.b])).toEqual([
      { action: 'vendor_contacts.update', entity_id: ids.a, actor_id: 'system:migration-0705' },
    ]);
  });

  it('leaves a vendor that has a primary contact, and a vendor without contacts, alone', async () => {
    expect(await contact(ids.c)).toEqual({ is_primary: false, version: 1 });
    expect(await contact(ids.d)).toEqual({ is_primary: true, version: 1 });
    expect(await migrationAudit([ids.c, ids.d])).toEqual([]);
    const { rows } = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.vendor_contacts WHERE vendor_id = $1',
      [v3],
    );
    expect(Number(rows[0]?.n)).toBe(0);
  });

  it('running 0705 again changes nothing', async () => {
    const auditBefore = await migrationAudit([ids.a, ids.b, ids.c, ids.d]);
    await runAgain();
    expect(await migrationAudit([ids.a, ids.b, ids.c, ids.d])).toEqual(auditBefore);
    expect(await contact(ids.a)).toEqual({ is_primary: true, version: 2 });
    expect(await contact(ids.c)).toEqual({ is_primary: false, version: 1 });
  });
});
