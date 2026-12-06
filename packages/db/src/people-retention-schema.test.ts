// 0385_retention_runs (P7 unit H05), with src/schema/people-retention.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/people-retention-schema.test.ts
//
// What must hold: one run row per entity, Kathmandu day and data class; a not_set row carries no months and no
// cut-off; a purged row carries a count and only a purged row does.
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

/** Runs fn in one transaction on the owner pool with the actor and acting entity set (like withTx). */
async function inTx<T>(scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:retention-schema-test'],
      ['bos.correlation_id', `retention-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

interface RunRow {
  run_date?: string;
  data_class?: string;
  retention_months?: number | null;
  cut_off?: string | null;
  outcome: string;
  purged_count?: number;
}

function insertRun(scope: Scope, row: RunRow): Promise<unknown> {
  return inTx(scope, (c) =>
    c.query(
      `INSERT INTO app.retention_runs
         (tenant_id, organization_id, run_date, data_class, retention_months, cut_off, outcome, purged_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        scope.tenantId,
        scope.organizationId,
        row.run_date ?? '2026-12-05',
        row.data_class ?? 'checkin_photo',
        row.retention_months ?? null,
        row.cut_off ?? null,
        row.outcome,
        row.purged_count ?? 0,
      ],
    ),
  );
}

async function pgError(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; constraint?: string };
  }
  throw new Error('expected the insert to fail');
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
});

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});

describe('0385 and src/schema/people-retention.ts', () => {
  it('D1 retention_runs keeps one row per entity, day and class', async () => {
    const scope = await createTenantWithEntity(owner);
    await insertRun(scope, { outcome: 'not_set' });
    await insertRun(scope, { outcome: 'not_set', data_class: 'raw_punches' });
    await insertRun(scope, { outcome: 'not_set', run_date: '2026-12-06' });
    const error = await pgError(insertRun(scope, { outcome: 'not_set' }));
    expect(error.code).toBe('23505');
    expect(error.constraint).toBe('retention_runs_tenant_org_date_class_unique');
  });

  it('D2 a not_set row has no months and no cut-off, and a purged row has a count', async () => {
    const scope = await createTenantWithEntity(owner);
    const notSet = await pgError(
      insertRun(scope, { outcome: 'not_set', retention_months: 6, cut_off: '2026-06-05' }),
    );
    expect(notSet).toMatchObject({ code: '23514', constraint: 'retention_runs_not_set_check' });
    const purgedNone = await pgError(
      insertRun(scope, {
        outcome: 'purged',
        retention_months: 6,
        cut_off: '2026-06-05',
        purged_count: 0,
      }),
    );
    expect(purgedNone).toMatchObject({ code: '23514', constraint: 'retention_runs_count_check' });
    const nothingDue = await pgError(
      insertRun(scope, {
        outcome: 'nothing_due',
        retention_months: 6,
        cut_off: '2026-06-05',
        purged_count: 2,
      }),
    );
    expect(nothingDue).toMatchObject({ code: '23514', constraint: 'retention_runs_count_check' });
    await insertRun(scope, {
      outcome: 'purged',
      retention_months: 6,
      cut_off: '2026-06-05',
      purged_count: 2,
    });
  });
});
