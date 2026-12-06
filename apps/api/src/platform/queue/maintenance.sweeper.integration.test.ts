// Integration test of the maintenance sweep on a real Postgres: the nightly run deletes idempotency keys older than
// 7 days in every tenant, in batches, and each delete leaves an audit event without the stored response.
// Real: migrations, the bos_app and bos_system roles, tenantScopedPool, TenantRunner and the audit trigger.
// Run: pnpm --filter @bos/api exec vitest run src/platform/queue/maintenance.sweeper.integration.test.ts
import 'reflect-metadata';

import { createTenantWithEntity, idempotencyKeys } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Db, tenantScopedPool } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { type TxScope, systemActor } from '../db/tx';
import { MaintenanceSweeper } from './maintenance.sweeper';
import { IDEMPOTENCY_RETENTION_BATCH } from './queue.constants';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-06T20:15:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let systemPool: Pool;
let appDb: Db;
let runner: TenantRunner;
let sweeper: MaintenanceSweeper;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  appPool.on('error', () => undefined);
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  appDb = drizzle({ client: tenantScopedPool(appPool) });
  runner = new TenantRunner(appDb, drizzle({ client: systemPool }));
  sweeper = new MaintenanceSweeper(runner);
});

afterAll(async () => {
  await appPool?.end();
  await systemPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

async function newScope(): Promise<TxScope> {
  const { tenantId, organizationId } = await createTenantWithEntity(ownerPool);
  return { tenantId, organizationId };
}

/** Inserts one key in `scope`, created at `createdAt`; returns its id. */
async function insertKey(
  scope: TxScope,
  key: string,
  createdAt: Date,
  response: unknown = null,
): Promise<string> {
  return runner.runInTenant(scope, systemActor('test-seed'), async (tx) => {
    const [row] = await tx
      .insert(idempotencyKeys)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        actorId: 'system:test-seed',
        command: 'test.cmd',
        key,
        requestHash: Buffer.alloc(32),
        response,
        createdAt,
      })
      .returning({ id: idempotencyKeys.id });
    return row!.id;
  });
}

async function keysOf(scope: TxScope): Promise<string[]> {
  return runner.runInTenant(scope, systemActor('test-read'), async (tx) => {
    const rows = await tx
      .select({ key: idempotencyKeys.key })
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.tenantId, scope.tenantId))
      .orderBy(idempotencyKeys.key);
    return rows.map((row) => row.key);
  });
}

describe('MaintenanceSweeper.sweep', () => {
  it('deletes a key 8 days old and keeps one 6 days old, in every tenant', async () => {
    const a = await newScope();
    const b = await newScope();
    for (const scope of [a, b]) {
      await insertKey(scope, 'old', daysAgo(8));
      await insertKey(scope, 'young', daysAgo(6));
    }

    const result = await sweeper.sweep(NOW);

    expect(await keysOf(a)).toEqual(['young']);
    expect(await keysOf(b)).toEqual(['young']);
    expect(result.idempotencyKeysDeleted).toBe(2);
    expect(result.tenants).toBeGreaterThanOrEqual(2);
    expect(result.failed).toEqual([]);
  });

  it('deletes in batches and stops at the batch cap', async () => {
    const scope = await newScope();
    const total = IDEMPOTENCY_RETENTION_BATCH + 5;
    await runner.runInTenant(scope, systemActor('test-seed'), async (tx) => {
      await tx.execute(sql`
        INSERT INTO app.idempotency_keys
          (tenant_id, organization_id, actor_id, command, key, request_hash, created_at)
        SELECT ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'system:test-seed', 'test.cmd',
               'bulk-' || n, decode(repeat('00', 32), 'hex'),
               ${daysAgo(9).toISOString()}::timestamptz
          FROM generate_series(1, ${total}) AS n`);
    });

    const first = await sweeper.sweep(NOW);
    expect(first.idempotencyKeysDeleted).toBe(total);
    expect(await keysOf(scope)).toEqual([]);

    const second = await sweeper.sweep(NOW);
    expect(second.idempotencyKeysDeleted).toBe(0);
  });

  it('each delete leaves an audit event without the stored response', async () => {
    const scope = await newScope();
    const id = await insertKey(scope, 'with-response', daysAgo(8), { secret: 'x' });

    await sweeper.sweep(NOW);

    // The app role may not read the audit schema; the owner pool can.
    const { rows } = await ownerPool.query<{ action: string; before: Record<string, unknown> }>(
      `SELECT action, before FROM audit.audit_events
        WHERE entity_type = 'idempotency_keys' AND entity_id = $1 AND action LIKE '%.delete'`,
      [id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.action).toBe('idempotency_keys.delete');
    expect(rows[0]!.before).not.toHaveProperty('response');
    expect(JSON.stringify(rows[0]!.before)).not.toContain('secret');
  });
});
