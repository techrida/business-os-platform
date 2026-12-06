// RESOLUTIONS-R3 R-08 (X-T06, migration 0312): audit.read_events, audit.verify_chain and audit.seal take their
// tenant from bos.tenant_id and refuse when it is unset, empty or not the tenant asked for; tenant enumeration
// (audit.tenants_with_rows) is owner-only. Called as bos_app, the role the API runs as.
// Run with: pnpm --filter @bos/db exec vitest run src/audit-tenant-guard.test.ts
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

const newScope = (): Scope => ({ tenantId: randomUUID(), organizationId: randomUUID() });

/** The bos.* settings withTx() sets (apps/api/src/platform/db/tx.ts), for one transaction. */
function settingsFor(scope: Scope, over: Record<string, string> = {}): Record<string, string> {
  return {
    'bos.tenant_id': scope.tenantId,
    'bos.organization_id': scope.organizationId,
    'bos.actor_kind': 'system',
    'bos.actor_id': 'audit-test',
    'bos.correlation_id': randomUUID(),
    'bos.ip': '',
    'bos.user_agent': '',
    ...over,
  };
}

/** Runs fn in one transaction on `pool`, after set_config(..., true) of each setting (like withTx). */
async function inTx<T>(
  pool: Pool,
  settings: Record<string, string> | null,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of Object.entries(settings ?? {})) {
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

const READ = 'SELECT id FROM audit.read_events($1, NULL, NULL, NULL, NULL, NULL, NULL, 10)';
const VERIFY = 'SELECT ok, "rows" FROM audit.verify_chain($1, (now() AT TIME ZONE \'UTC\')::date)';
const SEAL = "SELECT sealed FROM audit.seal($1, date '2020-01-01')";
const GUARD = /bos\.tenant_id is not set or is not the tenant asked for/;
const GUARDED = [
  ['read_events', READ],
  ['verify_chain', VERIFY],
  ['seal', SEAL],
] as const;

const refused = { code: '42501', message: expect.stringMatching(GUARD) as unknown };

let A: Scope;
let B: Scope;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
  A = newScope();
  B = newScope();
  await inTx(app, settingsFor(A), (c) =>
    c.query("SELECT audit.record('test.guard', 'test', 'g-1', NULL, NULL, NULL)"),
  );
});

afterAll(async () => {
  await Promise.all([owner?.end(), app?.end()]);
  await testDb?.drop();
});

describe('audit routines check the tenant (R-08)', () => {
  it('G1 each guarded routine answers for the tenant set in the transaction', async () => {
    const read = await inTx(app, settingsFor(A), (c) => c.query(READ, [A.tenantId]));
    expect(read.rows).toHaveLength(1);
    const verify = await inTx(app, settingsFor(A), (c) => c.query(VERIFY, [A.tenantId]));
    expect(verify.rows).toEqual([{ ok: true, rows: '1' }]);
    const seal = await inTx(app, settingsFor(A), (c) => c.query(SEAL, [A.tenantId]));
    expect(seal.rows).toEqual([{ sealed: false }]);
  });

  it.each(GUARDED)('G2 %s refuses when no tenant is set', async (_name, q) => {
    await expect(app.query(q, [A.tenantId])).rejects.toMatchObject(refused);
  });

  it.each(GUARDED)('G3 %s refuses an empty tenant setting', async (_name, q) => {
    await expect(
      inTx(app, { 'bos.tenant_id': '' }, (c) => c.query(q, [A.tenantId])),
    ).rejects.toMatchObject(refused);
  });

  it.each(GUARDED)('G4 %s refuses another tenant', async (_name, q) => {
    await expect(inTx(app, settingsFor(B), (c) => c.query(q, [A.tenantId]))).rejects.toMatchObject(
      refused,
    );
  });

  it.each(GUARDED)(
    'G5 %s refuses a null tenant argument even with a tenant set',
    async (_name, q) => {
      await expect(inTx(app, settingsFor(A), (c) => c.query(q, [null]))).rejects.toMatchObject(
        refused,
      );
    },
  );

  it('G6 the app role cannot enumerate tenants', async () => {
    const q = "SELECT t FROM audit.tenants_with_rows((now() AT TIME ZONE 'UTC')::date) AS t";
    await expect(app.query(q)).rejects.toMatchObject({
      code: '42501',
      message: expect.stringContaining(
        'permission denied for function tenants_with_rows',
      ) as unknown,
    });
    const { rows } = await owner.query<{ t: string }>(q);
    expect(rows.map((r) => r.t)).toContain(A.tenantId);
  });

  it('G7 the guard applies to the owner too', async () => {
    await expect(owner.query(READ, [A.tenantId])).rejects.toMatchObject(refused);
  });
});
