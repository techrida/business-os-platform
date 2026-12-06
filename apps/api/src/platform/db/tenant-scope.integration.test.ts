// Integration tests for tenantScopedPool (X-T03): a bare statement sent straight to the pool runs in its own short
// transaction with bos.tenant_id set from the scope. Needs Docker. Every isolation read goes through the app role
// (bos_app): the owner skips policies, so a read through it proves nothing.
import { createTenantWithEntity } from '@bos/db';
import { type TestDatabase, createTestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { bindIdentity, runWithRequestStore } from '../tenancy/request-context';
import { tenantScopedPool } from './db.module';
import { TenantScopeMissingError, runWithTenantScope, scopedBeginSql } from './tenant-scope';

const scopeSample = pgSchema('app').table('scope_sample', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  note: text('note').notNull(),
});

let testDb: TestDatabase;
let owner: Pool;
let pool: Pool;
let tenantA: string;
let tenantB: string;

function identity(tenantId: string) {
  return {
    tenantId,
    organizationId: tenantId,
    orgKind: 'staff' as const,
    partyId: null,
    idpOrgId: tenantId,
    userId: 'user-1',
    roles: ['admin'],
    departmentId: null,
    tokenExp: 1_900_000_000,
  };
}

/**
 * Runs `fn` inside a request store bound to `tenantId`, as the tenancy interceptor leaves it. A drizzle query is a
 * lazy thenable, so it is awaited inside the store: returned unawaited, it would run after the store is gone.
 */
function inBoundRequest<T>(tenantId: string, fn: () => PromiseLike<T>): Promise<T> {
  return runWithRequestStore(`corr-${tenantId}`, async () => {
    bindIdentity(identity(tenantId));
    return await fn();
  });
}

/** drizzle wraps a driver error in DrizzleQueryError; the original is its `cause`. */
function rootCause(error: unknown): unknown {
  let current = error;
  while (current instanceof Error && current.cause !== undefined) current = current.cause;
  return current;
}

const notes = (rows: { note: string }[]) => rows.map((row) => row.note).sort();

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  pool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  tenantA = (await createTenantWithEntity(pool)).tenantId;
  tenantB = (await createTenantWithEntity(pool)).tenantId;
  await owner.query(
    `CREATE TABLE app.scope_sample (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       tenant_id uuid NOT NULL REFERENCES app.tenants(id),
       note text NOT NULL)`,
  );
  await owner.query("SELECT app.enable_tenant_rls('app.scope_sample')");
  await owner.query(
    `INSERT INTO app.scope_sample (tenant_id, note) VALUES ($1, 'row of A'), ($2, 'row of B')`,
    [tenantA, tenantB],
  );
});

afterAll(async () => {
  await pool?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('tenantScopedPool', () => {
  it('a bare read inside a bound request sees only its tenant', async () => {
    const db = drizzle({ client: tenantScopedPool(pool) });
    const rows = await inBoundRequest(tenantA, () => db.select().from(scopeSample));
    expect(notes(rows)).toEqual(['row of A']);
  });

  it('a bare read with no identity in a request throws', async () => {
    const db = drizzle({ client: tenantScopedPool(pool) });
    const error: unknown = await runWithRequestStore(
      'corr-unbound',
      async () => await db.select().from(scopeSample),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    const cause = rootCause(error);
    expect(cause).toBeInstanceOf(TenantScopeMissingError);
    expect((cause as TenantScopeMissingError).code).toBe('tenant_scope_missing');
  });

  it('the tenant setting does not leak to the next statement', async () => {
    const single = new Pool({ connectionString: testDb.appUrl, max: 1 });
    try {
      const db = drizzle({ client: tenantScopedPool(single) });
      expect(notes(await inBoundRequest(tenantA, () => db.select().from(scopeSample)))).toEqual([
        'row of A',
      ]);
      const { rows } = await single.query<{ t: string | null }>(
        "SELECT current_setting('bos.tenant_id', true) AS t",
      );
      expect([null, '']).toContain(rows[0]!.t);
    } finally {
      await single.end();
    }
  });

  it('a transaction is not wrapped and stays on one connection', async () => {
    const db = drizzle({ client: tenantScopedPool(pool) });
    const seen = await inBoundRequest(tenantA, () =>
      db.transaction(async (tx) => {
        const read = async () =>
          (
            await tx.execute<{ pid: number; xid: string }>(
              sql`SELECT pg_backend_pid() AS pid, txid_current()::text AS xid`,
            )
          ).rows[0]!;
        return [await read(), await read()];
      }),
    );
    expect(seen[0]!.pid).toBe(seen[1]!.pid);
    expect(seen[0]!.xid).toBe(seen[1]!.xid);
  });

  it('a failing bare statement rolls back and releases its connection', async () => {
    const db = drizzle({ client: tenantScopedPool(pool) });
    const error: unknown = await inBoundRequest(tenantA, () => db.execute(sql`SELECT 1/0`)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((rootCause(error) as { code?: string }).code).toBe('22012');
    expect(pool.totalCount - pool.idleCount).toBe(0);
  });

  it('runWithTenantScope scopes a statement outside a request', async () => {
    const db = drizzle({ client: tenantScopedPool(pool) });
    const rows = await runWithTenantScope(tenantB, async () => await db.select().from(scopeSample));
    expect(notes(rows)).toEqual(['row of B']);
  });

  it('outside a request and outside a scope a statement is refused', async () => {
    const db = drizzle({ client: tenantScopedPool(pool) });
    const error = await db
      .select()
      .from(scopeSample)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    const cause = rootCause(error);
    expect(cause).toBeInstanceOf(TenantScopeMissingError);
    expect((cause as TenantScopeMissingError).code).toBe('tenant_scope_missing');
  });

  it('a scoped statement costs two extra round trips', async () => {
    const counted = new Pool({ connectionString: testDb.appUrl, max: 1 });
    try {
      const texts: unknown[] = [];
      const connect = counted.connect.bind(counted) as () => Promise<PoolClient>;
      vi.spyOn(counted, 'connect').mockImplementation((async () => {
        const client = await connect();
        const query: (...args: unknown[]) => unknown = client.query.bind(client);
        vi.spyOn(client, 'query').mockImplementation((...args: unknown[]) => {
          const first = args[0];
          texts.push(typeof first === 'string' ? first : (first as { text: string }).text);
          return query(...args);
        });
        return client;
      }) as never);
      const db = drizzle({ client: tenantScopedPool(counted) });
      await inBoundRequest(tenantA, () => db.select().from(scopeSample));
      expect(texts).toHaveLength(3);
      expect(texts[0]).toBe(scopedBeginSql(tenantA));
      expect(texts[1]).toMatch(/from "app"\."scope_sample"/);
      expect(texts[2]).toBe('COMMIT');
    } finally {
      await counted.end();
    }
  });
});
