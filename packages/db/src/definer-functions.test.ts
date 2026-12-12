// The SECURITY DEFINER functions of the migrated schema, pinned (X-T01). A definer function runs with its owner's
// rights and skips row-level security, so each one needs its own tenant predicate or a recorded reason it is safe.
// A migration that adds one fails this test until its signature and verdict are added here.
// Needs Docker: a fully migrated database of its own. Run with:
//   pnpm --filter @bos/db exec vitest run src/definer-functions.test.ts
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

/**
 * Each definer function by its full signature ("schema.name(identity args)"), so a new overload of a reviewed name
 * is caught too, and its verdict. LEAD: not safe by itself; the owner unit named in the verdict fixes it.
 */
const DEFINER_FUNCTIONS: Readonly<Record<string, string>> = {
  'audit.append(p_tenant_id uuid, p_organization_id uuid, p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb, p_meta jsonb, p_occurred_at timestamp with time zone)':
    'safe: owner only',
  'audit.capture_row()': 'safe: acts on the row being written only',
  'audit.attach(tbl regclass, redact text[], ignore text[])': 'safe: owner only',
  'audit.record(p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb, p_meta jsonb)':
    'has a tenant predicate: bos.tenant_id, raises when unset',
  'audit.entity_user_actors(p_entity_type text, p_entity_id text, p_actions text[])':
    'has a tenant predicate: bos.tenant_id and bos.organization_id',
  'audit.read_events(p_tenant_id uuid, p_organization_id uuid, p_entity_type text, p_entity_id text, p_from timestamp with time zone, p_to timestamp with time zone, p_after_id bigint, p_lim integer)':
    'has a tenant predicate: raises 42501 unless bos.tenant_id equals p_tenant_id (X-T06, R-08)',
  'audit.verify_chain(p_tenant_id uuid, p_month date)':
    'has a tenant predicate: raises 42501 unless bos.tenant_id equals p_tenant_id (X-T06, R-08)',
  'audit.seal(p_tenant uuid, p_month date)':
    'has a tenant predicate: raises 42501 unless bos.tenant_id equals p_tenant (X-T06, R-08)',
  'audit.tenants_with_rows(p_month date)':
    'safe: owner only; EXECUTE revoked from bos_app (X-T06, R-08); global maintenance on the system connection',
  'audit.search_events(p_tenant_id uuid, p_organization_id uuid, p_entity_type text, p_entity_id text, p_actor_id text, p_action text, p_from timestamp with time zone, p_to timestamp with time zone, p_before_id bigint, p_after_id bigint, p_lim integer)':
    'has a tenant predicate: raises 42501 unless bos.tenant_id equals p_tenant_id',
  'audit.list_actions(p_tenant_id uuid, p_organization_id uuid)':
    'has a tenant predicate: raises 42501 unless bos.tenant_id equals p_tenant_id',
  'app.stock_movements_apply()':
    'safe: trigger; writes only the balance and cost rows of the inserted row',
  'app.stock_reservations_apply()': 'safe: trigger; writes only the balance row of the reservation',
  'app.purge_raw_attendance_logs(p_tenant_id uuid, p_organization_id uuid, p_before timestamp with time zone)':
    'has a tenant and entity predicate: raises 42501 unless bos.tenant_id and bos.organization_id equal the arguments, including when either setting is missing or empty (H17, R-08)',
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
    const { rows } = await owner.query<{ signature: string }>(
      `SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname IN ('app', 'audit', 'ops')`,
    );
    const found = rows.map((row) => row.signature).sort();
    expect(found).toEqual(Object.keys(DEFINER_FUNCTIONS).sort());
  });
});
