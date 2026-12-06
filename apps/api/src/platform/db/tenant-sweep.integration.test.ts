// Integration test of a sweep on a real Postgres: forEachTenant runs each callback inside that tenant's scope, so a
// bare statement on the scoped app pool sees and changes only that tenant's rows. Real: migrations, the bos_app and
// bos_system roles, tenantScopedPool and a sample table with the tenant policy of migration 0300. Faked: nothing.
// Run: pnpm --filter @bos/api exec vitest run src/platform/db/tenant-sweep.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Db, tenantScopedPool } from './db.module';
import { TenantRunner } from './tenant-run';
import { type TenantScopeDecision, resolveTenantScope } from './tenant-scope';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

type SampleRow = { id: string; tenant_id: string; note: string };

let testDb: TestDatabase;
let owner: Pool;
let appPool: Pool;
let systemPool: Pool;
let appDb: Db;
let runner: TenantRunner;
let tenantA: string;
let tenantB: string;
const rowIds: Record<string, string> = {};

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  appDb = drizzle({ client: tenantScopedPool(appPool) });
  runner = new TenantRunner(appDb, drizzle({ client: systemPool }));

  tenantA = (await createTenantWithEntity(owner)).tenantId;
  tenantB = (await createTenantWithEntity(owner)).tenantId;
  await owner.query(
    `CREATE TABLE app.sweep_sample (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       tenant_id uuid NOT NULL REFERENCES app.tenants(id),
       note text NOT NULL)`,
  );
  await owner.query("SELECT app.enable_tenant_rls('app.sweep_sample')");
  for (const tenantId of [tenantA, tenantB]) {
    await owner.query('BEGIN');
    await owner.query("SELECT set_config('bos.tenant_id', $1, true)", [tenantId]);
    const { rows } = await owner.query<{ id: string }>(
      "INSERT INTO app.sweep_sample (tenant_id, note) VALUES ($1, 'due') RETURNING id",
      [tenantId],
    );
    await owner.query('COMMIT');
    rowIds[tenantId] = rows[0]!.id;
  }
});

afterAll(async () => {
  await appPool?.end();
  await systemPool?.end();
  await owner?.end();
  await testDb?.drop();
});

async function readSample(): Promise<SampleRow[]> {
  const { rows } = await appDb.execute<SampleRow>(
    sql`SELECT id, tenant_id, note FROM app.sweep_sample ORDER BY tenant_id`,
  );
  return rows;
}

describe('forEachTenant and the tenant scope', () => {
  it("T1 forEachTenant runs each callback inside its tenant's scope", async () => {
    const seen: [string, TenantScopeDecision][] = [];
    await runner.forEachTenant('t', (scope) => {
      seen.push([scope.tenantId, resolveTenantScope()]);
      return Promise.resolve();
    });
    const ours = seen.filter(([tenantId]) => tenantId === tenantA || tenantId === tenantB);
    expect(ours.map(([tenantId]) => tenantId).sort()).toEqual([tenantA, tenantB].sort());
    for (const [tenantId, decision] of ours) {
      expect(decision).toEqual({ kind: 'tenant', tenantId });
    }
  });

  it('T2 a bare read in a sweep finds due work in both tenants, one tenant per pass', async () => {
    const found: Record<string, SampleRow[]> = {};
    const result = await runner.forEachTenant('t', async (scope) => {
      found[scope.tenantId] = await readSample();
    });
    expect(result.failed).toEqual([]);
    expect(found[tenantA]).toEqual([{ id: rowIds[tenantA], tenant_id: tenantA, note: 'due' }]);
    expect(found[tenantB]).toEqual([{ id: rowIds[tenantB], tenant_id: tenantB, note: 'due' }]);
  });

  it("T3 a bare write in tenant A's pass changes only tenant A's row", async () => {
    let updated: string[] = [];
    const result = await runner.forEachTenant('t', async (scope) => {
      if (scope.tenantId !== tenantA) return;
      const { rows } = await appDb.execute<{ id: string }>(
        sql`UPDATE app.sweep_sample SET note = 'touched' RETURNING id`,
      );
      updated = rows.map((row) => row.id);
    });
    expect(result.failed).toEqual([]);
    expect(updated).toEqual([rowIds[tenantA]]);
    const { rows } = await owner.query<{ note: string }>(
      'SELECT note FROM app.sweep_sample WHERE id = $1',
      [rowIds[tenantB]],
    );
    expect(rows[0]?.note).toBe('due');
  });

  it('T4 a tenant with no default entity is reported missing and never visited', async () => {
    const orphan = randomUUID();
    await owner.query('BEGIN');
    await owner.query("SELECT set_config('bos.tenant_id', $1, true)", [orphan]);
    await owner.query('INSERT INTO app.tenants (id) VALUES ($1)', [orphan]);
    await owner.query('COMMIT');

    const visited: string[] = [];
    const result = await runner.forEachTenant('t', (scope) => {
      visited.push(scope.tenantId);
      return Promise.resolve();
    });

    expect(result.missing).toEqual([orphan]);
    expect(result.failed).toEqual([]);
    expect(visited).toEqual(expect.arrayContaining([tenantA, tenantB]));
    expect(visited).not.toContain(orphan);
  });
});
