// Integration test for migration 0311_idempotency_keys_retention (P7 X-C21): the nightly retention delete finds a
// tenant's old idempotency keys through an index on (tenant_id, created_at), declared in SQL and in Drizzle.
// Needs Docker: a migrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/idempotency-retention-migration.test.ts
import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { idempotencyKeys } from './schema/idempotency.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const INDEX = 'idempotency_keys_tenant_created_idx';

let testDb: TestDatabase;
let pool: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
});

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

it('idempotency keys carry the tenant and created-at index', async () => {
  const { rows } = await pool.query<{ name: string; def: string }>(
    `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indrelid = 'app.idempotency_keys'::regclass
        AND NOT EXISTS (SELECT FROM pg_constraint k WHERE k.conindid = i.indexrelid)`,
  );
  const index = rows.find((row) => row.name === INDEX);
  expect(index?.def).toBe(
    `CREATE INDEX ${INDEX} ON app.idempotency_keys USING btree (tenant_id, created_at)`,
  );

  const drizzle = getTableConfig(idempotencyKeys).indexes.find(
    (entry) => entry.config.name === INDEX,
  );
  expect(drizzle?.config.columns.map((column) => ('name' in column ? column.name : ''))).toEqual([
    'tenant_id',
    'created_at',
  ]);
});
