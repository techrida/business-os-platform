// Integration test for migration 0300_tenant_rls_helpers (X-T01): app.current_tenant_id() and
// app.enable_tenant_rls() on a sample table, read as the app role. Needs Docker: a fully migrated database of its
// own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/tenant-rls-helpers-migration.test.ts
//
// The owner creates app.rls_sample and turns the policy on with the real helper. Every isolation read goes through
// the app role (bos_app): the owner and the superuser skip policies, so a read through them proves nothing.
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let tenantA: TenantWithEntity;
let tenantB: TenantWithEntity;

/** Runs `fn` in one transaction whose bos.tenant_id is `tenantId`, as withTx sets it, and commits. */
async function asTenant<T>(
  client: PoolClient,
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('bos.tenant_id', $1, true)", [tenantId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

/** Borrows one app-role connection for `fn` and gives it back. */
async function withAppClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await app.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

/** A connection of its own that has never set bos.tenant_id. */
async function withFreshAppPool<T>(fn: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: testDb.appUrl, max: 1 });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

const currentTenant = async (client: Pick<Pool, 'query'>): Promise<string | null> =>
  (await client.query<{ t: string | null }>('SELECT app.current_tenant_id()::text AS t')).rows[0]!
    .t;

const sampleNotes = async (client: Pick<Pool, 'query'>): Promise<string[]> =>
  (await client.query<{ note: string }>('SELECT note FROM app.rls_sample ORDER BY note')).rows.map(
    (row) => row.note,
  );

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
  tenantA = await createTenantWithEntity(app);
  tenantB = await createTenantWithEntity(app);
  await owner.query(
    `CREATE TABLE app.rls_sample (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       tenant_id uuid NOT NULL REFERENCES app.tenants(id),
       note text NOT NULL)`,
  );
  await owner.query("SELECT app.enable_tenant_rls('app.rls_sample')");
  await withAppClient((client) =>
    asTenant(client, tenantA.tenantId, (c) =>
      c.query('INSERT INTO app.rls_sample (tenant_id, note) VALUES ($1, $2)', [
        tenantA.tenantId,
        'row of A',
      ]),
    ),
  );
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('migration 0300: tenant policy helpers', () => {
  it('current_tenant_id is null when unset or empty and the tenant inside a transaction', async () => {
    await withFreshAppPool(async (pool) => expect(await currentTenant(pool)).toBeNull());
    await withAppClient(async (client) => {
      const during = await asTenant(client, tenantA.tenantId, (c) => currentTenant(c));
      expect(during).toBe(tenantA.tenantId);
      expect(await currentTenant(client)).toBeNull();
    });
  });

  it('tenant B reads no row of tenant A as the app role', async () => {
    await withAppClient(async (client) => {
      expect(await asTenant(client, tenantB.tenantId, (c) => sampleNotes(c))).toEqual([]);
      expect(await asTenant(client, tenantA.tenantId, (c) => sampleNotes(c))).toEqual(['row of A']);
    });
  });

  it('a connection that never set the tenant reads no row', async () => {
    await withFreshAppPool(async (pool) => expect(await sampleNotes(pool)).toEqual([]));
  });

  it('a pooled connection left with an empty tenant reads no row', async () => {
    await withAppClient(async (client) => {
      await asTenant(client, tenantA.tenantId, (c) => c.query('SELECT 1'));
      const { rows } = await client.query<{ setting: string | null }>(
        "SELECT current_setting('bos.tenant_id', true) AS setting",
      );
      expect(rows[0]!.setting).toBe('');
      expect(await sampleNotes(client)).toEqual([]);
    });
  });

  it('an insert for another tenant or with no tenant is refused', async () => {
    const insert = (c: Pick<Pool, 'query'>) =>
      c.query('INSERT INTO app.rls_sample (tenant_id, note) VALUES ($1, $2)', [
        tenantA.tenantId,
        'forged',
      ]);
    await withAppClient((client) =>
      expect(asTenant(client, tenantB.tenantId, insert)).rejects.toMatchObject({ code: '42501' }),
    );
    await withFreshAppPool((pool) => expect(insert(pool)).rejects.toMatchObject({ code: '42501' }));
  });

  it("tenant B cannot update or delete tenant A's row", async () => {
    await withAppClient(async (client) => {
      const counts = await asTenant(client, tenantB.tenantId, async (c) => ({
        updated: (await c.query("UPDATE app.rls_sample SET note = 'changed by B'")).rowCount,
        deleted: (await c.query('DELETE FROM app.rls_sample')).rowCount,
      }));
      expect(counts).toEqual({ updated: 0, deleted: 0 });
      expect(await asTenant(client, tenantA.tenantId, (c) => sampleNotes(c))).toEqual(['row of A']);
    });
  });

  it('the owner role still reads every row', async () => {
    const { rows } = await owner.query<{ tenant_id: string; note: string }>(
      'SELECT tenant_id, note FROM app.rls_sample',
    );
    expect(rows).toEqual([{ tenant_id: tenantA.tenantId, note: 'row of A' }]);
  });

  it('the helper refuses a missing column and a second call', async () => {
    await expect(
      owner.query("SELECT app.enable_tenant_rls('app.rls_sample', 'nope')"),
    ).rejects.toThrow(/no such column/);
    await expect(owner.query("SELECT app.enable_tenant_rls('app.rls_sample')")).rejects.toThrow(
      /already exists/,
    );
  });

  it('the helper refuses a table that already has another policy', async () => {
    // A second permissive policy would be ORed with tenant_isolation and let other tenants' rows through.
    await owner.query(
      'CREATE TABLE app.rls_sample_open (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)',
    );
    await owner.query('CREATE POLICY open_read ON app.rls_sample_open FOR SELECT USING (true)');
    await expect(
      owner.query("SELECT app.enable_tenant_rls('app.rls_sample_open')"),
    ).rejects.toThrow(/already exists/);
    const { rows } = await owner.query<{ polname: string }>(
      "SELECT polname FROM pg_policy WHERE polrelid = 'app.rls_sample_open'::regclass",
    );
    expect(rows).toEqual([{ polname: 'open_read' }]);
  });

  it('the app role may call current_tenant_id and may not call enable_tenant_rls', async () => {
    await expect(app.query('SELECT app.current_tenant_id()')).resolves.toBeDefined();
    await expect(app.query("SELECT app.enable_tenant_rls('app.rls_sample')")).rejects.toMatchObject(
      { code: '42501' },
    );
  });

  it('the helper builds the policy on another column', async () => {
    await owner.query('CREATE TABLE app.rls_sample_root (id uuid PRIMARY KEY)');
    await owner.query('INSERT INTO app.rls_sample_root (id) VALUES ($1), ($2)', [
      tenantA.tenantId,
      tenantB.tenantId,
    ]);
    await owner.query("SELECT app.enable_tenant_rls('app.rls_sample_root', 'id')");
    const ids = await withAppClient((client) =>
      asTenant(client, tenantA.tenantId, async (c) =>
        (await c.query<{ id: string }>('SELECT id FROM app.rls_sample_root')).rows.map(
          (row) => row.id,
        ),
      ),
    );
    expect(ids).toEqual([tenantA.tenantId]);
  });
});
