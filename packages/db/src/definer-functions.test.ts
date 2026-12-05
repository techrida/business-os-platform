// The SECURITY DEFINER functions of the migrated schema, pinned (X-T01). A definer function runs with its owner's
// rights and skips row-level security, so each one needs its own tenant predicate or a recorded reason it is safe.
// A migration that adds one fails this test until its name and verdict are added here.
// Needs Docker: a fully migrated database of its own. Run with:
//   pnpm --filter @bos/db exec vitest run src/definer-functions.test.ts
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

/** Each definer function ("schema.name") and its verdict. LEAD: not safe by itself; the lead assigns an owner. */
const DEFINER_FUNCTIONS: Readonly<Record<string, string>> = {
  'audit.append': 'safe: owner only',
  'audit.capture_row': 'safe: acts on the row being written only',
  'audit.attach': 'safe: owner only',
  'audit.record': 'has a tenant predicate: bos.tenant_id, raises when unset',
  'audit.entity_user_actors': 'has a tenant predicate: bos.tenant_id and bos.organization_id',
  'audit.read_events': "LEAD: trusts the caller's p_tenant_id argument",
  'audit.verify_chain': "LEAD: trusts the caller's p_tenant_id argument",
  'audit.seal': "LEAD: trusts the caller's p_tenant argument, and writes",
  'audit.tenants_with_rows': 'LEAD: cross-tenant read on the app role, returns ids only',
};

let testDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
});

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});

describe('definer functions', () => {
  it('the definer functions are exactly the reviewed list', async () => {
    const { rows } = await owner.query<{ schema_name: string; function_name: string }>(
      `SELECT DISTINCT n.nspname AS schema_name, p.proname AS function_name
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname IN ('app', 'audit', 'ops')`,
    );
    const found = rows.map((row) => `${row.schema_name}.${row.function_name}`).sort();
    expect(found).toEqual(Object.keys(DEFINER_FUNCTIONS).sort());
  });
});
