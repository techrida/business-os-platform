// Integration test of TenantRunner on a real Postgres: runInTenant opens the job's transaction in its tenant, and
// forEachTenant calls a sweep once per tenant with that tenant's default legal entity. Real: migrations, the bos_app
// role, the bos_system role for the work list, withTx and a sample table with the tenant policy of migration 0300.
// Faked: nothing.
// Run: pnpm --filter @bos/api exec vitest run src/platform/db/tenant-run.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from './db.module';
import { TenantRunner } from './tenant-run';
import { type Actor, type TxScope, systemActor, withTx } from './tx';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let systemPool: Pool;
let db: Db;
let runner: TenantRunner;
let scopeA: TxScope;
let scopeB: TxScope;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  db = drizzle({ client: appPool });
  // forEachTenant lists tenants on SYSTEM_DB, as the API wires it: under row-level security bos_app sees none (X-T06).
  runner = new TenantRunner(db, drizzle({ client: systemPool }));

  const a = await createTenantWithEntity(appPool);
  const b = await createTenantWithEntity(appPool);
  scopeA = { tenantId: a.tenantId, organizationId: a.organizationId };
  scopeB = { tenantId: b.tenantId, organizationId: b.organizationId };

  await ownerPool.query(
    `CREATE TABLE app.rls_job_sample (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       tenant_id uuid NOT NULL REFERENCES app.tenants(id),
       note text NOT NULL)`,
  );
  await ownerPool.query("SELECT app.enable_tenant_rls('app.rls_job_sample')");
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.rls_job_sample (tenant_id, note) VALUES (${scopeA.tenantId}, 'row of A')`,
    ),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await systemPool?.end();
  await testDb?.drop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The tenants forEachTenant should visit, read as the owner: each tenant's default entity, in tenant order. */
async function expectedSweep(): Promise<TxScope[]> {
  const { rows } = await ownerPool.query<{ tenant_id: string; id: string }>(
    'SELECT tenant_id, id FROM app.organizations WHERE is_default ORDER BY tenant_id',
  );
  return rows.map((row) => ({ tenantId: row.tenant_id, organizationId: row.id }));
}

/** The SQLSTATE of a pg error, also when drizzle wrapped it in `cause`. */
function sqlState(error: unknown): unknown {
  const e = error as { code?: unknown; cause?: { code?: unknown } };
  return e.code ?? e.cause?.code;
}

describe('TenantRunner', () => {
  it('runInTenant sets the scope and the actor and returns the result', async () => {
    const result = await runner.runInTenant(scopeA, systemActor('t'), async (tx) => {
      const { rows } = await tx.execute<{ tenant: string; organization: string; actor: string }>(
        sql`SELECT current_setting('bos.tenant_id') AS tenant,
                   current_setting('bos.organization_id') AS organization,
                   current_setting('bos.actor_id') AS actor`,
      );
      return rows[0];
    });
    expect(result).toEqual({
      tenant: scopeA.tenantId,
      organization: scopeA.organizationId,
      actor: 'system:t',
    });
  });

  it('runInTenant rolls back when the work throws', async () => {
    const note = `rolled back ${randomUUID()}`;
    await expect(
      runner.runInTenant(scopeA, systemActor('t'), async (tx) => {
        await tx.execute(
          sql`INSERT INTO app.rls_job_sample (tenant_id, note) VALUES (${scopeA.tenantId}, ${note})`,
        );
        throw new Error('the job failed');
      }),
    ).rejects.toThrow('the job failed');
    const { rows } = await runner.runInTenant(scopeA, systemActor('t'), (tx) =>
      tx.execute(sql`SELECT id FROM app.rls_job_sample WHERE note = ${note}`),
    );
    expect(rows).toEqual([]);
  });

  it("a job for tenant B cannot read or change tenant A's row", async () => {
    const seen = await runner.runInTenant(scopeB, systemActor('t'), async (tx) => ({
      rows: (await tx.execute(sql`SELECT id FROM app.rls_job_sample`)).rows.length,
      updated: (await tx.execute(sql`UPDATE app.rls_job_sample SET note = 'changed by B'`))
        .rowCount,
    }));
    expect(seen).toEqual({ rows: 0, updated: 0 });
    const insert = runner.runInTenant(scopeB, systemActor('t'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.rls_job_sample (tenant_id, note) VALUES (${scopeA.tenantId}, 'forged')`,
      ),
    );
    const error = await insert.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(sqlState(error)).toBe('42501');
  });

  it('forEachTenant calls once per tenant with its default entity', async () => {
    const expected = await expectedSweep();
    expect(expected).toEqual(expect.arrayContaining([scopeA, scopeB]));
    const calls: { scope: TxScope; actor: Actor }[] = [];
    const result = await runner.forEachTenant('t', (scope, actor) => {
      calls.push({ scope, actor });
      return Promise.resolve();
    });
    expect(calls.map((call) => call.scope)).toEqual(expected);
    expect(new Set(calls.map((call) => call.actor.id))).toEqual(new Set(['system:t']));
    expect(result).toEqual({ tenants: expected.length, failed: [], missing: [] });
  });

  it('forEachTenant goes on after one tenant fails', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const expected = await expectedSweep();
    // The first tenant in sweep order fails, so a sweep that stopped there would visit no other tenant.
    const failing = expected[0]!.tenantId;
    const visited: string[] = [];
    const result = await runner.forEachTenant('t', (scope) => {
      visited.push(scope.tenantId);
      return scope.tenantId === failing
        ? Promise.reject(new Error('the first tenant broke'))
        : Promise.resolve();
    });
    expect(visited).toEqual(expected.map((scope) => scope.tenantId));
    expect(result).toEqual({
      tenants: expected.length,
      failed: [{ tenantId: failing, message: 'the first tenant broke' }],
      missing: [],
    });
    expect(logged).toHaveBeenCalledWith(
      `t: tenant ${failing} failed: the first tenant broke`,
      expect.any(String),
    );
  });

  it('a tenant with a second entity is visited once', async () => {
    const otherEntityId = randomUUID();
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
            VALUES (${otherEntityId}, ${scopeA.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                    ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
      ),
    );
    const callsForA: TxScope[] = [];
    await runner.forEachTenant('t', (scope) => {
      if (scope.tenantId === scopeA.tenantId) callsForA.push(scope);
      return Promise.resolve();
    });
    expect(callsForA).toEqual([scopeA]);
  });
});
