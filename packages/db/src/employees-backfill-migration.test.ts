// Integration test for migration 0371_employees_backfill (P7 unit H02): one employee row per staff membership that
// exists before the upgrade, numbered E-0001, E-0002, ... per entity in the order the logins were created, with the
// status read from the login, audited under system:migration-0371, and nothing added on a second run.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/employees-backfill-migration.test.ts
//
// The database is migrated up to the migration before 0371, users are written the way v0.5.8 stores them (each test
// in a tenant of its own), then the real runner applies 0371 and nothing after it. Writes set the bos.* audit
// settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createParty, createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0371_employees_backfill';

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
let sql0371: string[];

/** Rows each test writes before 0371 runs, in the order the tests register them. */
const seeds: Array<() => Promise<void>> = [];

/** One transaction as bos_owner with the audit settings the triggers need. */
async function writeAs<T>(
  tenantId: string,
  organizationId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'employees-backfill-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.tenant_id', $2, true),
              set_config('bos.organization_id', $3, true)`,
      [randomUUID(), tenantId, organizationId],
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

interface LegacyUser {
  createdAt: string;
  status?: 'invited' | 'active' | 'inactive';
  displayName?: string | null;
  email?: string | null;
  lockReason?: 'admin' | null;
  inviteCancelledAt?: string | null;
  hiddenReason?: 'service_account' | null;
  /** Defaults to the tenant's staff IdP org. */
  idpOrgId?: string;
  /** Entities the user is a member of; the first is the default. Defaults to the tenant's default entity. */
  memberships?: string[];
}

/** An app.users row and its app.user_entities rows, every column given the way v0.5.8 stores them. */
async function insertLegacyUser(org: TenantWithEntity, user: LegacyUser): Promise<string> {
  const id = randomUUID();
  const memberships = user.memberships ?? [org.organizationId];
  await writeAs(org.tenantId, org.organizationId, async (client) => {
    await client.query(
      `INSERT INTO app.users (id, tenant_id, idp_org_id, zitadel_user_id, email, display_name, status,
                              lock_reason, locked_at, invite_cancelled_at, hidden_reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $8::text IS NULL THEN NULL ELSE now() END, $9, $10, $11)`,
      [
        id,
        org.tenantId,
        user.idpOrgId ?? org.idpOrgId,
        `legacy-${id}`,
        user.email === undefined ? `${id.slice(0, 8)}@example.test` : user.email,
        user.displayName === undefined ? `Staff ${id.slice(0, 8)}` : user.displayName,
        user.status ?? 'active',
        user.lockReason ?? null,
        user.inviteCancelledAt ?? null,
        user.hiddenReason ?? null,
        user.createdAt,
      ],
    );
    for (const [i, organizationId] of memberships.entries()) {
      await client.query(
        `INSERT INTO app.user_entities (tenant_id, organization_id, user_id, is_default)
         VALUES ($1, $2, $3, $4)`,
        [org.tenantId, organizationId, id, i === 0],
      );
    }
  });
  return id;
}

interface EmployeeRow {
  employee_no: string;
  user_id: string | null;
  legal_name: string;
  status: string;
  suspend_reason: string | null;
  record_complete: boolean;
}

async function employeesOf(organizationId: string): Promise<EmployeeRow[]> {
  const { rows } = await pool.query<EmployeeRow>(
    `SELECT employee_no, user_id, legal_name, status, suspend_reason, record_complete
       FROM app.employees WHERE organization_id = $1 ORDER BY employee_no`,
    [organizationId],
  );
  return rows;
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0371-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  sql0371 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  testDb = await createTestDatabase({ migrated: false });
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  await runMigrations(testDb.ownerUrl, folder);
  for (const seed of seeds) await seed();

  // Extend the before folder through 0371 only (RESOLUTIONS-R3 R-61): B7 counts every employee row, and a later
  // migration that writes employees would move that count.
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

describe('0371 one employee row per staff membership', () => {
  let b1: { org: TenantWithEntity; users: Record<string, string> };
  seeds.push(async () => {
    const org = await createTenantWithEntity(pool);
    const users: Record<string, string> = {};
    // Written out of order: the numbers follow created_at, not the insert order.
    for (const hour of ['12', '10', '11']) {
      users[hour] = await insertLegacyUser(org, {
        createdAt: `2025-06-01T${hour}:00:00Z`,
        displayName: `Staff at ${hour}`,
      });
    }
    b1 = { org, users };
  });

  it('B1 an active staff login gets an active, incomplete record numbered from E-0001', async () => {
    expect(await employeesOf(b1.org.organizationId)).toEqual(
      ['10', '11', '12'].map((hour, i) => ({
        employee_no: `E-000${i + 1}`,
        user_id: b1.users[hour],
        legal_name: `Staff at ${hour}`,
        status: 'active',
        suspend_reason: null,
        record_complete: false,
      })),
    );
  });

  let b2: { org: TenantWithEntity; userId: string };
  seeds.push(async () => {
    const org = await createTenantWithEntity(pool);
    const userId = await insertLegacyUser(org, {
      createdAt: '2025-06-02T10:00:00Z',
      status: 'invited',
    });
    b2 = { org, userId };
  });

  it('B2 an invited login gets an onboarding record', async () => {
    expect(await employeesOf(b2.org.organizationId)).toEqual([
      expect.objectContaining({ employee_no: 'E-0001', user_id: b2.userId, status: 'onboarding' }),
    ]);
  });

  let b3: { org: TenantWithEntity; userId: string };
  seeds.push(async () => {
    const org = await createTenantWithEntity(pool);
    const userId = await insertLegacyUser(org, {
      createdAt: '2025-06-03T10:00:00Z',
      status: 'inactive',
      lockReason: 'admin',
    });
    b3 = { org, userId };
  });

  it('B3 a locked inactive login stays active', async () => {
    expect(await employeesOf(b3.org.organizationId)).toEqual([
      expect.objectContaining({ user_id: b3.userId, status: 'active', suspend_reason: null }),
    ]);
  });

  let b4: { org: TenantWithEntity; userId: string };
  seeds.push(async () => {
    const org = await createTenantWithEntity(pool);
    const userId = await insertLegacyUser(org, {
      createdAt: '2025-06-04T10:00:00Z',
      status: 'inactive',
    });
    b4 = { org, userId };
  });

  it('B4 a deactivated login is suspended and flagged, never exited', async () => {
    expect(await employeesOf(b4.org.organizationId)).toEqual([
      expect.objectContaining({
        user_id: b4.userId,
        status: 'suspended',
        suspend_reason: 'Login deactivated',
      }),
    ]);
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM app.employees WHERE status = 'exited'`,
    );
    expect(Number(rows[0]?.n)).toBe(0);
  });

  let b5: { org: TenantWithEntity; excluded: string[]; blankName: string; noName: string };
  seeds.push(async () => {
    const org = await createTenantWithEntity(pool);
    const customer = await createParty(pool, { tenantId: org.tenantId, kind: 'customer' });
    const excluded = [
      await insertLegacyUser(org, {
        createdAt: '2025-06-05T09:00:00Z',
        hiddenReason: 'service_account',
        email: null,
      }),
      await insertLegacyUser(org, {
        createdAt: '2025-06-05T09:10:00Z',
        status: 'inactive',
        inviteCancelledAt: '2025-06-05T12:00:00Z',
      }),
      await insertLegacyUser(org, {
        createdAt: '2025-06-05T09:20:00Z',
        idpOrgId: customer.idpOrgId,
      }),
    ];
    const blankName = await insertLegacyUser(org, {
      createdAt: '2025-06-05T10:00:00Z',
      displayName: '   ',
      email: 'blank.name@example.test',
    });
    const noName = await insertLegacyUser(org, {
      createdAt: '2025-06-05T11:00:00Z',
      displayName: null,
      email: null,
    });
    b5 = { org, excluded, blankName, noName };
  });

  it('B5 hidden users, cancelled invites and portal users get no record', async () => {
    const rows = await employeesOf(b5.org.organizationId);
    expect(rows.map((r) => r.user_id)).toEqual([b5.blankName, b5.noName]);
    for (const userId of b5.excluded) expect(rows.map((r) => r.user_id)).not.toContain(userId);
    expect(rows.map((r) => r.legal_name)).toEqual([
      'blank.name@example.test',
      'Unnamed staff member',
    ]);
  });

  let b6: { org: TenantWithEntity; second: string; both: string; earlier: string };
  seeds.push(async () => {
    const org = await createTenantWithEntity(pool);
    const second = randomUUID();
    await writeAs(org.tenantId, second, (client) =>
      client.query(
        `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
         VALUES ($1, $2, $1, $3, $3, $3, false)`,
        [second, org.tenantId, `E-${second}`],
      ),
    );
    const earlier = await insertLegacyUser(org, {
      createdAt: '2025-06-06T09:00:00Z',
      memberships: [second],
    });
    const both = await insertLegacyUser(org, {
      createdAt: '2025-06-06T10:00:00Z',
      memberships: [org.organizationId, second],
    });
    b6 = { org, second, both, earlier };
  });

  it('B6 a login with two memberships gets one record in each entity', async () => {
    const pick = (rows: EmployeeRow[]) => rows.map((r) => [r.employee_no, r.user_id]);
    expect(pick(await employeesOf(b6.org.organizationId))).toEqual([['E-0001', b6.both]]);
    expect(pick(await employeesOf(b6.second))).toEqual([
      ['E-0001', b6.earlier],
      ['E-0002', b6.both],
    ]);
  });

  it('B7 every backfilled row is audited by the migration and a second run adds nothing', async () => {
    const count = async (text: string) => {
      const { rows } = await pool.query<{ n: string }>(text);
      return Number(rows[0]?.n);
    };
    const employeeCount = () => count('SELECT count(*) AS n FROM app.employees');
    const before = await employeeCount();
    expect(before).toBeGreaterThan(0);
    expect(
      await count(
        `SELECT count(*) AS n FROM audit.audit_events
          WHERE actor_id = 'system:migration-0371' AND entity_type = 'employees'`,
      ),
    ).toBe(before);

    // Statements 1 to 3 (lock timeout, actor settings, the insert loop) again, in one transaction as the runner does.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const statement of sql0371.slice(0, 3)) await client.query(statement);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    expect(await employeeCount()).toBe(before);
  });
});
