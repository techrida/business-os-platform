// Integration tests for 0520_gl_core and 0521_gl_core_rules (P7 unit F03) on a real, empty postgres started by
// Testcontainers (needs Docker). Run with: pnpm --filter @bos/db exec vitest run src/gl.test.ts
//
// What the ledger core must hold, written as bos_app (the API's role) unless a case says "owner":
//   * the migrations apply, and checkTenancy() (strict), checkAudit() and checkRls() find nothing; one tenant never
//     sees another tenant's journal;
//   * a journal names its posting event, one journal per event, generation and revision, one reversal per journal;
//   * a line has exactly one side above zero, and its accounting date and generation equal its header's;
//   * at commit, a journal has at least 2 lines and its debits equal its credits (deferred, so a transaction may pass
//     through an unbalanced state);
//   * journals and journal_lines are append-only, and a line is written in its journal's transaction;
//   * no journal lands in a hard-closed period of live books, except a closing journal;
//   * a line's account is in the journal's entity, postable, active and effective on the date, and a control account
//     refuses a manual journal line;
//   * an account is never deleted, its type, code and is_control are fixed once it has a line, and an account with
//     children is not made postable.
//
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the tenant and acting
// entity set per transaction like withTx (the tenant policy refuses a write without bos.tenant_id).
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const GL_TABLES = [
  'gl_accounts',
  'gl_account_roles',
  'gl_account_links',
  'journals',
  'journal_lines',
] as const;

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:gl-test'],
    ['bos.correlation_id', 'gl-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0520_gl_core and 0521_gl_core_rules on a migrated database', () => {
  it('creates the five ledger core tables', async () => {
    const { rows } = await owner.query<{ name: string; oid: string | null }>(
      `SELECT t AS name, to_regclass('app.' || t)::text AS oid FROM unnest($1::text[]) AS t`,
      [[...GL_TABLES]],
    );
    expect(rows.filter((r) => r.oid === null).map((r) => r.name)).toEqual([]);
  });

  it('passes checkTenancy() with the strict defaults', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
  });

  it('passes checkAudit()', async () => {
    await expect(checkAudit(owner)).resolves.toEqual([]);
  });

  it('passes checkRls() and has the tenant_isolation policy on the five tables', async () => {
    const violations = await checkRls(owner);
    expect(violations, describeRlsViolations(violations)).toEqual([]);
    const { rows } = await owner.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies
        WHERE schemaname = 'app' AND policyname = 'tenant_isolation' AND tablename = ANY($1)`,
      [[...GL_TABLES]],
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual([...GL_TABLES].sort());
  });
});
